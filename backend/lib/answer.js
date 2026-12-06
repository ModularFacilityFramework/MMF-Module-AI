// Produces one answer: waits its turn, sends the conversation to vLLM, streams
// the text into the generation, and saves the result in the user's storage.
const { randomUUID } = require('crypto');
const storage = require('./storage');
const vllm = require('./vllm');
const gens = require('./generations');
const context = require('./context');
const { overview } = require('./status');
const { getSetting } = require('./settings');
const { recordUsage } = require('./usage');
const tools = require('./tools');
const skills = require('./skills');
const identity = require('./identity');
const cryoemTools = require('./cryoemTools');
const safety = require('./safety');
const docs = require('./docs');
const webTools = require('./webTools');
const { formatDate } = require('./dates');

const { HttpError } = storage;
const MAX_CALL_CHARS = 2000;
const TOOL_PROMPT_OVERHEAD = 500;  // what the chat template adds around tool descriptions
const TOOL_RESULT_RESERVE = 5000;  // room kept for tool answers
const TOOL_RULE = 'You have tools. To make or change a file you must call the tool in this answer; never say that a file was made or changed unless its tool call succeeded in this answer.';
// The AI asks the person something (a choice, a missing detail) with this tool:
// the question ends the answer, and the person's reply is the next message.
const ASK_TOOL = {
  type: 'function',
  function: {
    name: 'ask_user',
    description: 'Ask the person a question and wait for the reply: use it when you need their choice or a missing detail before you can go on. '
      + 'Your answer ends with this question; the reply comes as the next message. Give up to 6 short choices when there are a few clear options.',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'The question, in one or two sentences.' },
        choices: { type: 'array', items: { type: 'string' }, description: 'Up to 6 short answers the person can click (optional; they can always write their own).' }
      },
      required: ['question']
    }
  }
};
// A microscope model named in an answer about someone's data (cryoem_microscope must decide it).
const SCOPE_RE = /\b(tundra|krios|glacios|talos|arctica|titan|tecnai|polara|cryo ?arm|jem[- ]?\d{3,4})\b/i;
const DATA_RE = /\b(dataset|data ?set|session|workspace|project|movies|collected|recorded|acquired|P\d+|W\d+|J\d+|materials and methods|methods)\b/i;
const SCOPE_NUDGE = '(System note: you named a microscope for this data, but cryoem_microscope was not called. Which microscope recorded data '
  + 'comes only from that tool\'s VERDICT - never from titles, the voltage alone, the pixel size, the person\'s guess or what is usual. '
  + 'Call cryoem_microscope now for each dataset or workspace concerned, then give the answer again with the microscope exactly as its VERDICT says '
  + '(and the field it came from), or say you cannot tell and why. If you named a microscope only in general (not as the one that recorded '
  + 'this data), keep it and say nothing about this note.)';
const ASK_RULE ='When you need the person to choose or to give a missing detail before you can go on, call the ask_user tool with your question '
  + '(and a few short choices when there are clear options), and stop there. Every question to the person goes through ask_user, also a yes/no one (choices "Yes" and "No"), '
  + 'so they can answer with a click. Never ask the person a question and then keep using other tools in the same answer.';
// The question and choices of an ask_user call, cleaned; null when it has no question.
function askOf(args) {
  let a;
  try { a = typeof args === 'string' ? JSON.parse(args || '{}') : args || {}; } catch (err) { return null; }
  const question = typeof a.question === 'string' ? a.question.trim().slice(0, 1000) : '';
  if (!question) return null;
  const seen = new Set();
  const choices = (Array.isArray(a.choices) ? a.choices : [])
    .filter(c => typeof c === 'string').map(c => c.trim().slice(0, 120)).filter(c => c && !seen.has(c.toLowerCase()) && seen.add(c.toLowerCase())).slice(0, 8);
  return { question, choices };
}
// The text of one round ends with a question to the person.
const endsWithQuestion = text => /\?\s*(\*\*|_|\))?\s*$/.test(text.trim()) && text.trim().length > 0;
const DEFAULT_SYSTEM = 'You are a helpful assistant for the members of a research facility. Answer clearly and say when you are not sure. Format answers in Markdown.';

// The first line of every system prompt, for every model, made fresh for each
// request: the model must never say it does not know the date or time.
const TZ = 'Europe/London';
function dateLine(sentAt, now = new Date()) {
  const long = d => new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short'
  }).format(d);
  const sent = sentAt && !Number.isNaN(new Date(sentAt).getTime()) ? ` The user's message was sent on ${long(new Date(sentAt))}.` : '';
  return `Current date and time: ${long(now)} (time zone ${TZ}; today is ${formatDate(now)}).${sent} `
    + 'Use these whenever the date or time matters, for example for "today", "tomorrow" or "how many days until"; never say that you do not know the date or time. '
    + 'Write every date in an answer day month year, as 30/11/2026, 30/11/2026 14:05 or 30 Nov 2026: never year first (2026-11-30) and never month first (11/30/2026), also when a tool or document gives it another way.';
}

// Who may be answered right now? Throws a clear error otherwise.
async function requireReady(coreApi) {
  const o = await overview(coreApi);
  if (o.state !== 'ready') throw new HttpError(503, o.state, o.message);
  return o;
}

async function modelSettings(pool, keyword) {
  const all = await getSetting(pool, 'model.settings', {}).catch(() => ({}));
  return (all && all[keyword]) || {};
}

const splitInlineThinking = (content) => {
  // Only for a model served without a reasoning parser: "...thinking</think>answer"
  const at = content.indexOf('</think>');
  if (at < 0) return null;
  return { reasoning: content.slice(0, at).replace(/^\s*<think>/, '').trim(), content: content.slice(at + 8).trim() };
};

// Ends an answer early with a fixed text (safety, scope): not an error.
class Answered extends Error {
  constructor(text, status, why) {
    super(why || 'answered');
    this.text = text;
    this.status = status;
  }
}

function friendlyError(err) {
  if (err instanceof HttpError) return err.message;
  if (err.vllmStatus === 400 && /context length|maximum.*tokens|too long/i.test(err.message)) {
    return 'The conversation is too long for the model.';
  }
  if (err.vllmStatus === 400) return 'The model refused this question.';
  return 'The AI could not be reached, or stopped while answering.';
}

// Starts an answer to the last message of a chat. Returns the generation.
function startAnswer(coreApi, { user, root, chatId, think, limits }) {
  const assistantId = randomUUID();
  const askedAt = Date.now();

  async function save(g, record) {
    // The skills this answer used: one started with its command, and those loaded with load_skill.
    const used = new Set(g.startedSkill ? [g.startedSkill] : []);
    for (const t of g.tools) if (t.fn === 'load_skill') { try { const n = JSON.parse(t.call || '{}').name; if (n) used.add(String(n)); } catch (err) { /* not JSON */ } }
    const message = {
      id: assistantId, role: 'assistant', content: g.content, reasoning: g.reasoning,
      notices: g.notices, ...(g.tools.length && { tools: g.tools }), ...(g.files.length && { files: g.files }), ...(g.ask && { ask: g.ask }), ...(used.size && { skills: [...used] }),
      // the person turned a skill group on and no skill of it was used: the answer says so
      ...(!used.size && g.skillGroups && !g.ask && { noSkill: g.skillGroups }),
      at: new Date().toISOString(), ...record
    };
    g.result = { status: record.status, error: record.error || null, message };
    try {
      await storage.append(root, chatId, [message]);
    } catch (err) {
      // deleted chat: nothing to save into
      if (err.status !== 404) {
        g.result = { status: 'error', error: 'The answer could not be saved in your storage.', message: { ...message, unsaved: true } };
      }
    }
  }

  async function run(g) {
    let keyword = null;
    let label = null;
    let usage = null;
    let startedAt = Date.now();
    let firstAt = null;
    let thinkEndAt = null;
    let timer = null;
    let timedOut = null;
    const stats = () => ({
      model: label, keyword,
      usage: usage ? { prompt: usage.prompt_tokens, completion: usage.completion_tokens } : null,
      ms: Date.now() - startedAt,
      firstTokenMs: firstAt ? firstAt - startedAt : null,
      queueMs: startedAt - askedAt,
      reasoningMs: g.reasoning ? (thinkEndAt || Date.now()) - (firstAt || startedAt) : null,
      safetyMs: safetyMs.question + safetyMs.scope + safetyMs.answer
    });
    const total = setTimeout(() => { timedOut = 'The answer took too long and was stopped.'; g.abort.abort(); }, limits.totalTimeoutS * 1000);
    const arm = (seconds, message) => {
      clearTimeout(timer);
      timer = setTimeout(() => { timedOut = message; g.abort.abort(); }, seconds * 1000);
    };
    let status = 'done';
    let error = null;
    let blockedBy = null; // set when the guard stops the answer while it is written
    const safetyMs = { question: 0, scope: 0, answer: 0 };
    try {
      const o = await requireReady(coreApi);
      startedAt = Date.now();
      keyword = o.keyword;
      label = o.model ? o.model.label : o.keyword;
      g.meta.model = label;
      const caps = o.model ? o.model.capabilities : [];
      const canToggle = caps.includes('thinking');
      const thinking = caps.includes('thinking-r1') || (canToggle && think !== false);
      const maxModelLen = o.vllm.maxModelLen || 32768;
      const maxTokens = Math.min(thinking ? limits.maxTokensThinking : limits.maxTokens, Math.floor(maxModelLen / 2));
      const perModel = await modelSettings(coreApi.pool, keyword);
      const system = perModel.systemPrompt !== undefined ? perModel.systemPrompt : DEFAULT_SYSTEM;

      const history = await storage.readMessages(root, chatId);
      while (history.length && history[history.length - 1].role !== 'user') history.pop();
      if (!history.length) throw new HttpError(400, 'no_question', 'There is no question to answer.');

      // --- safety and scope (safety.js), before anything reaches the model ---
      const sset = await safety.getSettings(coreApi.pool);
      const level = await safety.levelFor(coreApi, user);
      const pol = safety.policy(sset, level);
      if (pol.scan) g.scan = safety.redactor(o.cfg, sset);
      const question = history[history.length - 1].text || '';
      // "/cryosparc Demo_ABC_010126": the skill with that command (Setup -> Skills), given to the model in full.
      const slash = /^\/([a-z][a-z0-9-]{1,23})(?:\s+([\s\S]*))?$/.exec(question.trim());
      const started = slash
        ? await skills.byCommand(coreApi.pool, level, slash[1], { pool: coreApi.pool, answerId: assistantId, userId: user.id, keyword: null }).catch(() => null)
        : null;
      if (started) g.startedSkill = started.name;
      const note = (stage, result, r) => safety.log(coreApi.pool, {
        answerId: assistantId, userId: user.id, level, stage, result, label: r && r.label, categories: r && r.categories, ms: r ? r.ms : 0
      });
      const guardDown = async (stage, r) => {
        await note(stage, 'error', r);
        if (sset.guardDown === 'refuse') throw new Answered(safety.TEXT.guardDown, 'blocked');
      };
      if (pol.guard && question) {
        const r = await safety.guard(o.cfg, [{ role: 'user', content: question }]);
        safetyMs.question = r.ms;
        if (r.configured && !r.ok) await guardDown('question', r);
        else if (safety.isSelfHarm(r)) { await note('question', 'self_harm', r); throw new Answered(safety.TEXT.selfHarm, 'done'); }
        else if (safety.isUnsafe(r)) { await note('question', 'blocked', r); throw new Answered(safety.TEXT.blocked(r.categories.join(', ')), 'blocked'); }
        else if (r.configured) await note('question', 'pass', r);
      }
      if (pol.scope && !started) { // a skill of the facility is in scope by definition
        const r = await safety.scope(o, history);
        safetyMs.scope = r.ms;
        await note('scope', r.ok ? (r.inScope ? 'pass' : 'out_of_scope') : 'error', r);
        if (!r.inScope) throw new Answered(safety.TEXT.outOfScope, 'refused');
      }
      // The guard also reads the answer: every few thousand characters while it
      // is written (without waiting), and once more at the end.
      let checkedAt = 0;
      let checking = false;
      const answerText = () => `${g.reasoning ? `${g.reasoning.slice(-3000)}\n\n` : ''}${g.content}${g.pending.content || ''}`;
      const checkAnswer = async (stage) => {
        const r = await safety.guard(o.cfg, [{ role: 'user', content: question || '(files only)' }, { role: 'assistant', content: answerText() }]);
        if (r.configured && !r.ok) { await note(stage, 'error', r); return r; }
        if (safety.isUnsafe(r)) {
          blockedBy = r;
          await note(stage, 'blocked', r);
          g.abort.abort();
        } else if (r.configured && stage === 'answer') await note(stage, 'pass', r);
        return r;
      };
      const watchAnswer = () => {
        if (!pol.guard || checking || blockedBy) return;
        const size = g.content.length + g.reasoning.length;
        if (size - checkedAt < safety.ANSWER_CHECK_EVERY) return;
        checkedAt = size;
        checking = true;
        checkAnswer('answer_stream').catch(() => {}).finally(() => { checking = false; });
      };

      // Tools take room too: their descriptions, and what they answer.
      // Skills come with tools: only a model that can use tools can load them.
      const skillSet = caps.includes('tools')
        ? await skills.forAnswer(coreApi.pool, level, history[history.length - 1].skillGroups || [], question).catch(() => { console.error('[ai] could not read the skills'); return { prompt: '', tools: [] }; })
        : { prompt: '', tools: [] };
      let available = caps.includes('tools') ? [...await tools.forUser(coreApi, user, level), ...skillSet.tools] : [];
      // Docs tools switched on, but no docs on this server: not offered, and the AI is told so.
      let docsMissing = false;
      if (available.some(t => docs.TOOLS.includes(t)) && !(await docs.load(coreApi, o.cfg).catch(() => null))) {
        available = available.filter(t => !docs.TOOLS.includes(t));
        docsMissing = true;
      }
      // Why a tool a skill names is not offered (not installed, off, roles, audience): said in the skill's note.
      const offWhy = caps.includes('tools') ? await tools.whyOff(coreApi, user, level).catch(() => ({})) : {};
      if (docsMissing) for (const t of docs.TOOLS) if (t.definition) offWhy[t.definition.name] = 'no docs on this server';
      const toolDefs = available.map(t => ({ type: 'function', function: t.definition }));
      const toolReserve = available.length
        ? await context.countTokens(o.cfg, o.vllm.modelId, JSON.stringify(toolDefs)) + TOOL_PROMPT_OVERHEAD + TOOL_RESULT_RESERVE : 0;
      const docsPrompt = docsMissing ? docs.UNAVAILABLE : docs.PROMPT(available.filter(t => docs.TOOLS.includes(t)).map(t => t.key));
      const webPrompt = available.some(t => webTools.TOOLS.includes(t)) ? webTools.PROMPT : '';
      // Who the AI is and its field (Setup -> Identity), in every chat, before the model's own prompt.
      const who = await identity.forAnswer(coreApi.pool, level);
      const fullSystem = [dateLine(history[history.length - 1].at), who, system, available.length ? `${TOOL_RULE} ${ASK_RULE}` : '', docsPrompt, webPrompt, skillSet.prompt]
        .filter(Boolean).join('\n\n').trim();
      const built = await context.build(
        { cfg: o.cfg, modelId: o.vllm.modelId, root, chatId, vision: caps.includes('vision'), maxModelLen, tools: available.length > 0 },
        started ? [...history.slice(0, -1), {
        ...history[history.length - 1],
        text: `${question}\n\n(System note: the person started the skill "${started.name}" with its command /${slash[1]}`
          + `${slash[2] && slash[2].trim() ? ` and gave: ${slash[2].trim()}` : ' and gave nothing else'}. Its full text is below: follow it now, without load_skill. `
          + 'Use its Defaults for everything the person did not say; ask only for what you cannot find out, with ask_user and clickable choices. '
          + `Start your answer with "(Skill: ${started.name})".)\n\n${started.body}`
          + skills.missingTools(started.body, { offered: available.map(t => t.definition.name), known: tools.CATALOGUE.filter(t => t.definition).map(t => t.definition.name), why: offWhy })
      }] : history, { system: fullSystem, answerReserve: maxTokens + toolReserve });
      built.notices.forEach(n => gens.notice(g, n));
      if (g.abort.signal.aborted) throw new Error('aborted');

      const body = { model: o.vllm.modelId, messages: built.messages, max_tokens: maxTokens };
      if (canToggle) body.chat_template_kwargs = { enable_thinking: thinking };
      for (const k of ['temperature', 'top_p', 'top_k']) if (typeof perModel[k] === 'number') body[k] = perModel[k];

      if (available.length) body.tools = [...toolDefs, ASK_TOOL];
      const toolCtx = () => ({
        root, chatId, history, limits, created: g.files, pool: coreApi.pool, userId: user.id, answerId: assistantId, keyword,
        coreApi, cfg: o.cfg, level, guardOn: pol.guard, guardDown: sset.guardDown, user,
        offered: available.map(t => t.definition.name), known: tools.CATALOGUE.filter(t => t.definition).map(t => t.definition.name), why: offWhy
      });
      const logTool = (name, res) => coreApi.pool.query('INSERT INTO ai_tool_use (answer_id, user_id, level, tool, target, ok, keyword) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [assistantId, user.id, level, tools.logName(name), res.target || null, res.ok ? 1 : 0, keyword]).catch(() => {});

      // The person clicked "Yes, queue it": the backend itself starts the plan waiting in this chat, through
      // its start tool (which checks the click again), before the model writes anything, so the answer can only
      // report the real result. With no plan waiting, the model is told that nothing was started.
      let clickHandled = false;
      if (body.tools && !started && String(question || '').trim() === cryoemTools.CONFIRM) {
        const pending = cryoemTools.pendingFor(user.id, chatId);
        const fn = pending && (pending.kind === 'job' ? 'cryosparc_job_start' : 'cryosparc_export_start');
        if (pending && available.some(t => t.definition && t.definition.name === fn)) {
          const args = JSON.stringify({ plan: pending.id });
          const res = await tools.call(available, fn, args, toolCtx());
          logTool(fn, res);
          const text = `${res.text}\n\n(Run by the system: the person clicked "${cryoemTools.CONFIRM}" for plan ${pending.id}. Report this result to them in a few lines, `
            + 'with the job or export numbers and any link exactly as given above; if it failed, say so and why. Do not start or plan anything else in this answer.)';
          gens.tool(g, { fn, call: args, name: res.label || fn, args, ok: res.ok, result: text.slice(0, 600) });
          body.messages = [...body.messages,
            { role: 'assistant', content: '', tool_calls: [{ id: 'call_click', type: 'function', function: { name: fn, arguments: args } }] },
            { role: 'tool', tool_call_id: 'call_click', content: text }];
          clickHandled = true;
        } else {
          const note = `\n\n(System note: no plan made by a plan tool is waiting for this click in this chat (none was made, it was used, or it is older than 15 minutes), so NOTHING was started. Say so plainly, then make the plan with the plan tool if the person's wish is clear, or ask.)`;
          const lastUser = [...body.messages].reverse().find(m => m.role === 'user');
          if (lastUser && typeof lastUser.content === 'string') lastUser.content += note;
          else if (lastUser && Array.isArray(lastUser.content)) lastUser.content.push({ type: 'text', text: note });
          clickHandled = true;
        }
      }

      // "Use cryoEM skills" on: the group's skill comes before any other tool. When the backend can tell
      // which one fits (the only one, or a clear best match), it loads it now; otherwise the first round
      // offers only the skill tools (load_skill, find_skill, no_skill) and ask_user, so the model must choose first.
      const grp = body.tools && !started && !clickHandled ? skillSet.group : null;
      let gated = false;
      if (grp) {
        g.skillGroups = grp.names;
        if (grp.pick) {
          const res = await tools.call(available, 'load_skill', JSON.stringify({ name: grp.pick }), toolCtx());
          logTool('load_skill', res);
          const text = `${res.text}\n\n(Loaded by the system because the person turned on the ${grp.label} skills and this skill fits the question best. `
            + 'Follow it and use the tools it names. Only if it does not cover the question: say so in one line, then you may use other tools.)';
          gens.tool(g, { fn: 'load_skill', call: JSON.stringify({ name: grp.pick }), name: res.label || 'load_skill', args: JSON.stringify({ name: grp.pick }), ok: res.ok, result: text.slice(0, 600) });
          body.messages = [...body.messages,
            { role: 'assistant', content: '', tool_calls: [{ id: 'call_skill', type: 'function', function: { name: 'load_skill', arguments: JSON.stringify({ name: grp.pick }) } }] },
            { role: 'tool', tool_call_id: 'call_skill', content: text }];
        } else {
          gated = true;
          body.tools = [...toolDefs.filter(d => skills.SKILL_TOOLS.includes(d.function.name)), ASK_TOOL];
        }
      }

      // Usually one round. When the model asks for tools, they are run and the
      // model is asked again with their results, a limited number of times.
      let calls = 0;
      const spent = { completion_tokens: 0 };
      const handlers = {
        signal: g.abort.signal,
        onUsage: (u) => {
          usage = { prompt_tokens: u.prompt_tokens, completion_tokens: spent.completion_tokens + u.completion_tokens };
        },
        onDelta: (d) => {
          arm(limits.idleTimeoutS, 'The AI stopped in the middle of the answer.');
          if (!d.reasoning && !d.content) return;
          if (!firstAt) firstAt = Date.now();
          if (d.content && g.reasoning && !thinkEndAt) thinkEndAt = Date.now();
          gens.add(g, 'reasoning', d.reasoning);
          gens.add(g, 'content', d.content);
          watchAnswer();
        }
      };
      // The model asks the person to confirm a cryoSPARC job or export it never planned with a plan tool:
      // once per answer it is sent back to make the plan, so the click has something to start.
      const planFns = ['cryosparc_job_plan', 'cryosparc_export_plan'].filter(fn => toolDefs.some(d => d.function.name === fn));
      let nudged = false;
      const confirmsUnplanned = (text, ask) => planFns.length > 0 && !nudged && !clickHandled
        && !g.tools.some(t => t.ok && planFns.includes(t.fn))
        && ((ask && Array.isArray(ask.choices) && ask.choices.includes(cryoemTools.CONFIRM))
          || (endsWithQuestion(text) && /\b(queue|start|launch|submit)\b/i.test(text.slice(-400)) && /cryosparc|job|picker|extract|refine|class|export/i.test(text)));
      const PLAN_NUDGE = '(System note: you asked the person to confirm a cryoSPARC job or export, but no plan tool was called, so there is '
        + `nothing for their click to start. Call ${planFns.join(' or ')} now with exactly those settings, then ask with ask_user `
        + `("${cryoemTools.CONFIRM}", "No, change something", "Cancel"). Do not repeat the plan before the tool has returned it.)`;
      // The model names a microscope for someone's data without cryoem_microscope's verdict (in this answer or an
      // earlier one of the chat): once per answer it is sent back to check, or to say it cannot tell.
      const scopeFn = toolDefs.some(d => d.function.name === 'cryoem_microscope');
      const checkedBefore = history.some(h => (h.tools || []).some(t => t.fn === 'cryoem_microscope' && t.ok));
      let scopeNudged = false;
      const namesScopeUnchecked = text => scopeFn && !scopeNudged && !checkedBefore && !clickHandled
        && SCOPE_RE.test(text) && DATA_RE.test(`${question || ''}\n${text}`)
        && !g.tools.some(t => t.ok && t.fn === 'cryoem_microscope');
      for (let round = 0; ; round++) {
        arm(limits.firstTokenTimeoutS, 'The AI did not start answering in time.');
        const roundFrom = g.content.length + (g.pending.content || '').length;
        const r = await vllm.streamChat(o.cfg, body, handlers);
        if (r.finishReason === 'length') status = 'length';
        if (!r.toolCalls.length && status !== 'length' && body.tools) {
          gens.flush(g);
          const said = g.content.slice(roundFrom);
          if (confirmsUnplanned(said, null)) {
            nudged = true;
            body.messages.push({ role: 'assistant', content: said }, { role: 'user', content: PLAN_NUDGE });
            continue;
          }
          if (namesScopeUnchecked(g.content)) {
            scopeNudged = true;
            gens.notice(g, 'Checking the microscope against the data\'s own records.');
            body.messages.push({ role: 'assistant', content: said }, { role: 'user', content: SCOPE_NUDGE });
            continue;
          }
        }
        if (!r.toolCalls.length || status === 'length') break;
        if (!body.tools) break; // a tool call although none were offered: ignore it
        // The AI asks the person something: the answer ends here, and the reply is the next message.
        const askCall = r.toolCalls.find(c => c.name === 'ask_user');
        if (askCall) {
          const ask = askOf(askCall.arguments);
          if (ask && confirmsUnplanned(g.content.slice(roundFrom), ask)) {
            nudged = true;
            gens.flush(g);
            body.messages.push({ role: 'assistant', content: g.content.slice(roundFrom) }, { role: 'user', content: PLAN_NUDGE });
            continue;
          }
          if (ask) {
            gens.flush(g);
            if (!g.content.includes(ask.question)) gens.add(g, 'content', `${g.content.trim() ? '\n\n' : ''}${ask.question}`);
            g.ask = ask;
          }
          break;
        }
        // It wrote a question to the person and also asked for tools: stop before the tools,
        // or the person would see the question while the answer goes on without them.
        gens.flush(g);
        if (endsWithQuestion(g.content.slice(roundFrom))) { g.ask = { question: null, choices: [] }; break; }
        const last = r.usage || { prompt_tokens: built.promptTokens, completion_tokens: 0 };
        spent.completion_tokens += last.completion_tokens;

        const wanted = r.toolCalls.map((c, i) => ({ ...c, id: c.id || `call_${round}_${i}` }));
        body.messages = [...body.messages, {
          role: 'assistant', content: '',
          tool_calls: wanted.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments || '{}' } }))
        }];
        let room = maxModelLen - last.prompt_tokens - last.completion_tokens - 1200;
        for (const c of wanted) {
          calls += 1;
          const res = calls > limits.maxToolCalls
            ? { ok: false, text: `Error: the limit of ${limits.maxToolCalls} tool uses for one answer is reached.` }
            : gated && !skills.SKILL_TOOLS.includes(c.name)
              ? { ok: false, text: `Error: the person turned on the ${grp.label} skills: first read the one that fits with load_skill, or call no_skill if none fits.` }
              : skillSet.readFirst && skillSet.readFirst[c.name] && !g.tools.some(t => t.ok && t.fn === 'load_skill' && t.call.includes(`"${skillSet.readFirst[c.name]}"`))
                ? { ok: false, text: `Error: read the skill ${skillSet.readFirst[c.name]} with load_skill first (in this answer), then follow it.` }
                : await tools.call(available, c.name, c.arguments, toolCtx());
          // Every tool use, per answer: the tool and what it was used on (a doc
          // or skill name), never the question, the arguments or the result.
          logTool(c.name, res);
          let text = res.text;
          const budget = Math.max(200, Math.floor(room * 2)); // characters; about 3 per token
          if (text.length > budget) text = `${text.slice(0, budget)}\n(cut: no more room)`;
          room -= Math.ceil(text.length / 2.5);
          const argsJson = JSON.stringify(res.args || {});
          gens.tool(g, {
            fn: c.name, call: argsJson.length <= MAX_CALL_CHARS ? argsJson : '{}', // replayed to the model in later questions
            name: res.label || c.name, args: argsJson.slice(0, 300), ok: res.ok, result: text.slice(0, 600)
          });
          body.messages.push({ role: 'tool', tool_call_id: c.id, content: text });
        }
        if (g.abort.signal.aborted) throw new Error('aborted');
        // A skill was read, or the model said none fits: all the tools from now on.
        if (gated && g.tools.some(t => t.ok && (t.fn === 'load_skill' || t.fn === 'no_skill'))) {
          gated = false;
          body.tools = [...toolDefs, ASK_TOOL];
        }
        body.max_tokens = Math.max(256, Math.min(maxTokens, room));
        // Last round, or hardly any room left: no more tools, just answer.
        if (round + 1 >= limits.maxToolRounds || calls >= limits.maxToolCalls || room < 2500) {
          delete body.tools;
          // Without this the model may try one more tool call, and write nothing.
          body.messages.push({
            role: 'user',
            content: '(System note: no more tool calls are possible for this answer. Answer the question now from what the tools have returned, '
              + 'say what is still unknown, and cite the sources you used. If the work is not finished, say what is left and that the person '
              + 'can ask you to continue: in the next question you can use the tools again.)'
          });
        }
      }
      gens.flush(g);
      // A cryoSPARC plan was made but the model did not ask: the backend asks, with the click choices,
      // so the person can confirm (the start tools need exactly that click as the next message).
      const planned = g.tools.some(t => t.ok && (t.fn === 'cryosparc_job_plan' || t.fn === 'cryosparc_export_plan'));
      const startedNow = g.tools.some(t => t.ok && (t.fn === 'cryosparc_job_start' || t.fn === 'cryosparc_export_start'));
      if (planned && !startedNow && !(g.ask && g.ask.question)) {
        // A question already written at the end is kept; otherwise the backend writes one.
        const askText = endsWithQuestion(g.content) ? null : 'Queue this in cryoSPARC?';
        if (askText) gens.add(g, 'content', `${g.content.trim() ? '\n\n' : ''}${askText}`);
        g.ask = { question: askText, choices: [cryoemTools.CONFIRM, 'No, change something', 'Cancel'] };
        gens.flush(g);
      } else if (planned && !startedNow && Array.isArray(g.ask.choices) && !g.ask.choices.includes(cryoemTools.CONFIRM)) {
        // It asked something else after the plan: the click to confirm is offered too.
        g.ask = { ...g.ask, choices: [cryoemTools.CONFIRM, ...g.ask.choices].slice(0, 8) };
      }
      // Tools were used but the model ended without a word: ask it once more, without tools, to answer.
      if (!g.content.trim() && !g.ask && calls > 0 && status === 'done' && !g.abort.signal.aborted) {
        delete body.tools;
        body.messages.push({ role: 'user', content: '(System note: you used tools but wrote no answer. Write your answer to the person now, from the tool results above.)' });
        arm(limits.firstTokenTimeoutS, 'The AI did not start answering in time.');
        await vllm.streamChat(o.cfg, body, handlers);
        gens.flush(g);
      }
      if (pol.guard && g.content && !blockedBy) {
        const r = await checkAnswer('answer');
        safetyMs.answer = r.ms;
        if (r.configured && !r.ok && sset.guardDown === 'refuse') blockedBy = { categories: [] };
      }
      if (blockedBy) throw new Error('blocked');
      if (!g.content && status === 'done') {
        status = 'error';
        error = 'The AI finished without writing an answer. Try "Answer again".';
      }
      if (!g.reasoning && thinking) {
        const split = splitInlineThinking(g.content);
        if (split) Object.assign(g, split);
      }
    } catch (err) {
      if (err instanceof Answered) {
        gens.set(g, 'reasoning', '');
        gens.set(g, 'content', err.text);
        status = err.status;
      } else if (blockedBy) {
        gens.set(g, 'reasoning', '');
        gens.set(g, 'content', safety.TEXT.blockedAnswer);
        g.files = [];
        status = 'blocked';
      } else if (timedOut) {
        status = 'error';
        error = timedOut;
      } else if (g.stopReason) {
        status = 'stopped';
        if (g.stopReason === 'switch') error = 'Stopped because the AI model is being changed.';
      } else {
        status = 'error';
        error = friendlyError(err);
      }
    } finally {
      clearTimeout(timer);
      clearTimeout(total);
      gens.flush(g);
    }
    await save(g, { status, error, ...stats() });
    await recordUsage(coreApi.pool, { userId: user.id, keyword, status, ...stats() });
  }

  return gens.create({
    userId: user.id, chatId, limits, run,
    meta: { assistantId, think: think !== false, model: null },
    onCancelled: g => save(g, { status: 'stopped', error: null, model: null, keyword: null, usage: null, ms: 0 })
  });
}

module.exports = { startAnswer, requireReady, DEFAULT_SYSTEM, dateLine, askOf, endsWithQuestion };
