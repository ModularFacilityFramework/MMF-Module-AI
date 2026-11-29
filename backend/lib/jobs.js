// Background jobs from Nucleo (the facility's job engine): one request to the
// loaded model, answered with one JSON result. No tools, no web, nothing
// stored but a log line. The contract was agreed with nucleo (29/11/2026,
// "ai-link"); the route is POST /ai/internal/complete, signed in with core's
// service token (routes/internalRoutes.js).
//
// Jobs wait in their own lane of the answer queue (generations.js): they start
// only when no chat question is waiting, at most limits.maxJobs at once, and
// a job never starts a model switch.
//
// Safety follows the user the job acts for (core's findServiceUser), as in the
// chat: the guard on guard_text (what a person typed; the facility context
// Nucleo adds is not sent to the guard) and on the whole answer, in pieces;
// for the Standard level also the scope check on guard_text and the output
// scan. Developers get what the safety settings give them (by default no
// scope check and no scan).
//
// Logged (ai_job_log, ai_safety_log): service, purpose, user, job, request id,
// model, tokens, guard results, scan count, times. Never the text, the images
// or the answer.
const { randomUUID } = require('crypto');
const gens = require('./generations');
const vllm = require('./vllm');
const safety = require('./safety');
const { getLimits, MB } = require('./limits');
const { requireReady, dateLine } = require('./answer');

const KINDS = ['text', 'vision'];
const ROLES = ['system', 'user', 'assistant'];
const IMAGE_RE = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/;
const MAX_MESSAGES = 100;
const MAX_IMAGES = 10;
const MAX_TOKENS = 16384;
const GUARD_PIECE = 12000;  // the guard reads at most this much at once
const PURPOSE_RE = /^[a-z][a-z0-9_-]{0,31}:[A-Za-z0-9_.@-]{1,80}$/;
const REF_RE = /^[A-Za-z0-9_.:@/-]{1,200}$/;
const USERNAME_RE = /^[A-Za-z0-9_.@-]{1,64}$/;
const RETRY_S = 30;

class JobError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details || {};
  }
}
const bad = (field, message) => new JobError(400, 'bad_request', message, { field });

// The request, checked. Nothing about it is trusted.
function parse(body, limits) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const str = (field, re, what) => {
    if (typeof b[field] !== 'string' || !re.test(b[field])) throw bad(field, `${field}: ${what}.`);
    return b[field];
  };
  const purpose = str('purpose', PURPOSE_RE, 'give "nucleo:<skill>@<version>"');
  const user = str('user', USERNAME_RE, 'give the username');
  const job = str('job', REF_RE, 'give 1 to 200 letters, digits or . _ : @ / -');
  const requestId = str('request_id', REF_RE, 'give 1 to 200 letters, digits or . _ : @ / -');

  const model = b.model && typeof b.model === 'object' ? b.model : null;
  if (!model || !KINDS.includes(model.kind)) throw bad('model', `model.kind must be one of ${KINDS.join(', ')}.`);
  const prefer = typeof model.prefer === 'string' ? model.prefer.slice(0, 32) : null;

  if (!Array.isArray(b.messages) || !b.messages.length || b.messages.length > MAX_MESSAGES) {
    throw bad('messages', `messages must be a list of 1 to ${MAX_MESSAGES} messages.`);
  }
  let textBytes = 0;
  let images = 0;
  const messages = b.messages.map((m, i) => {
    if (!m || !ROLES.includes(m.role)) throw bad('messages', `Message ${i + 1}: role must be system, user or assistant.`);
    if (typeof m.content === 'string') { textBytes += Buffer.byteLength(m.content); return { role: m.role, content: m.content }; }
    if (!Array.isArray(m.content) || !m.content.length) throw bad('messages', `Message ${i + 1}: content must be a text or a list of parts.`);
    const parts = m.content.map((p) => {
      if (p && p.type === 'text' && typeof p.text === 'string') { textBytes += Buffer.byteLength(p.text); return { type: 'text', text: p.text }; }
      const url = p && p.type === 'image_url' && p.image_url && typeof p.image_url.url === 'string' ? p.image_url.url : null;
      const found = url && IMAGE_RE.exec(url);
      if (!found) throw bad('messages', `Message ${i + 1}: a part must be text, or an image_url with a data: URL (PNG, JPEG or WebP, base64).`);
      if (m.role !== 'user') throw bad('messages', `Message ${i + 1}: only user messages may hold images.`);
      const size = Buffer.from(found[2], 'base64').length;
      if (!size) throw bad('messages', `Message ${i + 1}: an image is empty.`);
      if (size > limits.maxImageMB * MB) throw new JobError(413, 'too_large', `An image is larger than ${limits.maxImageMB} MB.`, { limit: `${limits.maxImageMB} MB per image` });
      images += 1;
      return { type: 'image_url', image_url: { url } };
    });
    return { role: m.role, content: parts };
  });
  if (messages[messages.length - 1].role !== 'user') throw bad('messages', 'The last message must be from the user.');
  if (textBytes > limits.maxPromptKB * 1024) throw new JobError(413, 'too_large', `The text is longer than ${limits.maxPromptKB} KB.`, { limit: `${limits.maxPromptKB} KB of text` });
  const maxImages = Math.min(MAX_IMAGES, limits.maxFilesPerMessage);
  if (images > maxImages) throw new JobError(413, 'too_large', `At most ${maxImages} images per request.`, { limit: `${maxImages} images` });
  if (images && model.kind !== 'vision') throw bad('model', 'Images need model.kind "vision".');

  if (typeof b.guard_text !== 'string') throw bad('guard_text', 'guard_text must be a text (empty when nothing was typed).');
  if (b.guard_text.length > GUARD_PIECE) throw bad('guard_text', `guard_text is longer than ${GUARD_PIECE} characters.`);
  if (!Number.isInteger(b.max_tokens) || b.max_tokens < 1 || b.max_tokens > MAX_TOKENS) throw bad('max_tokens', `max_tokens must be a whole number from 1 to ${MAX_TOKENS}.`);
  const temperature = b.temperature === undefined || b.temperature === null ? null : b.temperature;
  if (temperature !== null && !(typeof temperature === 'number' && temperature >= 0 && temperature <= 2)) throw bad('temperature', 'temperature must be from 0 to 2.');
  for (const f of ['thinking', 'json']) if (b[f] !== undefined && typeof b[f] !== 'boolean') throw bad(f, `${f} must be true or false.`);
  if (!Number.isInteger(b.wait_s) || b.wait_s < 0) throw bad('wait_s', 'wait_s must be a whole number of seconds.');

  return {
    purpose, user, job, requestId, kind: model.kind, prefer, messages, images, guardText: b.guard_text.trim(),
    maxTokens: b.max_tokens, temperature, thinking: b.thinking === true, json: b.json === true,
    waitS: Math.min(b.wait_s, limits.jobWaitS)
  };
}

// The date goes first in the system message, as in the chat.
function withDate(messages) {
  const out = messages.map(m => ({ ...m }));
  const first = out[0];
  if (first.role === 'system' && typeof first.content === 'string') first.content = `${dateLine(null)}\n\n${first.content}`;
  else out.unshift({ role: 'system', content: dateLine(null) });
  return out;
}

const pieces = (text, size) => {
  const out = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
};
const countHidden = (before, after) => {
  const n = s => s.split(safety.HIDDEN).length - 1;
  return Math.max(0, n(after) - n(before));
};

async function logJob(pool, r) {
  try {
    await pool.query(
      `INSERT INTO ai_job_log (job_id, service, purpose, username, user_id, job_ref, request_id, level, kind, keyword, status, code,
         images, prompt_tokens, completion_tokens, guard, redactions, queue_ms, first_token_ms, duration_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [r.id, r.service, r.purpose, r.username, r.userId, r.job, r.requestId, r.level, r.kind, r.keyword, r.status, r.code,
        r.images, r.tokensIn, r.tokensOut, r.guard, r.redactions, r.queueMs, r.firstTokenMs, r.ms]
    );
  } catch (err) {
    console.error('[ai] could not log a job');
  }
}

// What the lane looks like now (GET /ai/internal/status).
async function status(coreApi) {
  const limits = await getLimits(coreApi.pool);
  const c = gens.counts();
  let model = null;
  let kinds = [];
  try {
    const o = await requireReady(coreApi);
    model = o.keyword;
    const caps = o.model ? o.model.capabilities : [];
    kinds = ['text', ...(caps.includes('vision') ? ['vision'] : [])];
  } catch (err) { /* not ready: no model */ }
  return { model, kinds, switching: Boolean(gens.held()), lane: { running: c.jobsRunning, waiting: c.jobsWaiting, max: limits.maxJobs } };
}

// Runs one job for `service` (core's req.service.name). Resolves with the 200
// answer; throws JobError for every refusal.
async function run(coreApi, req) {
  const service = req.service.name;
  const pool = coreApi.pool;
  const limits = await getLimits(pool);
  const p = parse(req.body, limits);
  const id = randomUUID();
  const askedAt = Date.now();
  const base = {
    id, service, purpose: p.purpose, username: p.user, userId: null, job: p.job, requestId: p.requestId, level: null, kind: p.kind,
    keyword: null, images: p.images, tokensIn: null, tokensOut: null, guard: null, redactions: null, queueMs: null, firstTokenMs: null, ms: null
  };
  const refuse = async (err) => {
    await logJob(pool, { ...base, status: 'refused', code: err.code });
    throw err;
  };

  const user = await coreApi.findServiceUser(req, { username: p.user }).catch(() => null);
  if (!user) return refuse(new JobError(403, 'forbidden', 'This user does not exist, cannot sign in, or may not use the AI module.'));
  base.userId = user.id;
  if (!limits.maxJobs) return refuse(new JobError(503, 'busy', 'Background jobs are switched off.', { retry_after_s: 300, reason: 'jobs_off' }));
  if (gens.held()) return refuse(new JobError(503, 'busy', 'The AI model is being changed.', { retry_after_s: 60, reason: 'switching' }));
  if (gens.counts().jobsWaiting >= limits.maxJobQueue) return refuse(new JobError(503, 'busy', 'Too many jobs are waiting.', { retry_after_s: RETRY_S, reason: 'queue_full' }));
  let o;
  try { o = await requireReady(coreApi); } catch (err) {
    return refuse(new JobError(503, 'busy', 'The AI is not ready.', { retry_after_s: 60, reason: err.code || 'not_ready' }));
  }
  base.keyword = o.keyword;
  const caps = o.model ? o.model.capabilities : [];
  if (p.kind === 'vision' && !caps.includes('vision')) {
    return refuse(new JobError(409, 'model_unavailable', `The loaded model (${o.keyword}) cannot read images, and jobs never change the model.`, { loaded: o.keyword, kind: p.kind }));
  }

  const level = await safety.levelFor(coreApi, user);
  base.level = level;
  const sset = await safety.getSettings(pool);
  const pol = safety.policy(sset, level);
  const guardLog = [];
  const note = (stage, result, r) => safety.log(pool, {
    answerId: id, userId: user.id, level, stage, result, label: r && r.label, categories: r && r.categories, ms: r ? r.ms : 0
  });

  return new Promise((resolve, reject) => {
    let waitTimer = null;
    let outcome = null; // { ok: answer } or { err: JobError }
    const g = gens.create({
      userId: user.id, chatId: null, limits, lane: 'job',
      meta: { purpose: p.purpose, service },
      onCancelled: async () => {},
      run: async (gen) => {
        clearTimeout(waitTimer);
        const startedAt = Date.now();
        base.queueMs = startedAt - askedAt;
        let firstAt = null;
        let timer = null;
        let timedOut = null;
        const arm = (seconds, stage) => {
          clearTimeout(timer);
          timer = setTimeout(() => { timedOut = stage; gen.abort.abort(); }, seconds * 1000);
        };
        const total = setTimeout(() => { timedOut = 'answer'; gen.abort.abort(); }, limits.totalTimeoutS * 1000);
        // One guard check, logged and reported. Returns true when it blocks.
        const check = async (stage, messages) => {
          const r = await safety.guard(o.cfg, messages);
          if (r.configured && !r.ok) {
            await note(stage, 'error', r);
            guardLog.push({ stage, result: 'error', categories: [] });
            if (sset.guardDown === 'refuse') throw new JobError(503, 'busy', 'The safety check is not available right now.', { retry_after_s: 60, reason: 'guard_down' });
            return false;
          }
          if (!r.configured) return false;
          const blocked = safety.isUnsafe(r) || safety.isSelfHarm(r);
          await note(stage, blocked ? 'blocked' : 'pass', r);
          guardLog.push({ stage, result: r.label.toLowerCase(), categories: r.categories });
          if (blocked) throw new JobError(422, 'guard_refused', 'The safety check refused this request.', { stage, categories: r.categories });
          return false;
        };
        try {
          if (pol.guard && p.guardText) await check('question', [{ role: 'user', content: p.guardText }]);
          if (pol.scope && p.guardText) {
            const r = await safety.scope(o, [{ role: 'user', text: p.guardText }]);
            await note('scope', r.ok ? (r.inScope ? 'pass' : 'out_of_scope') : 'error', r);
            if (!r.inScope) throw new JobError(422, 'guard_refused', 'This request is outside what the facility AI is for.', { stage: 'scope', categories: ['Out of scope'] });
          }
          const body = { model: o.vllm.modelId, messages: withDate(p.messages), max_tokens: p.maxTokens };
          if (p.temperature !== null) body.temperature = p.temperature;
          if (caps.includes('thinking')) body.chat_template_kwargs = { enable_thinking: p.thinking };
          if (p.json) body.response_format = { type: 'json_object' };
          let text = '';
          arm(limits.firstTokenTimeoutS, 'first_token');
          const r = await vllm.streamChat(o.cfg, body, {
            signal: gen.abort.signal,
            onDelta: (d) => {
              if (!d.content && !d.reasoning) return;
              if (!firstAt) firstAt = Date.now();
              arm(limits.idleTimeoutS, 'answer');
              if (d.content) text += d.content;
            },
            onUsage: (u) => { base.tokensIn = u.prompt_tokens; base.tokensOut = u.completion_tokens; }
          });
          const at = text.indexOf('</think>'); // a model served without a reasoning parser
          if (at >= 0) text = text.slice(at + 8);
          text = text.trim();
          // The whole answer, in pieces the guard can read, each with the question.
          if (pol.guard && text) {
            for (const piece of pieces(text, GUARD_PIECE)) {
              await check('answer', [{ role: 'user', content: p.guardText || '(no typed text)' }, { role: 'assistant', content: piece }]);
            }
          }
          let redactions = 0;
          if (pol.scan) {
            const scanned = safety.redactor(o.cfg, sset)(text);
            redactions = countHidden(text, scanned);
            text = scanned;
          }
          base.redactions = redactions;
          outcome = {
            ok: {
              text, model: o.keyword, finish_reason: r.finishReason === 'length' ? 'length' : 'stop',
              tokens: { in: base.tokensIn, out: base.tokensOut },
              guard: guardLog, scan: { applied: Boolean(pol.scan), redactions },
              timing: { queue_ms: base.queueMs, first_token_ms: firstAt ? firstAt - startedAt : null, total_ms: Date.now() - startedAt },
              request_id: p.requestId
            }
          };
        } catch (err) {
          if (err instanceof JobError) outcome = { err };
          else if (gen.stopReason === 'switch') outcome = { err: new JobError(503, 'busy', 'Stopped because the AI model is being changed.', { retry_after_s: 60, reason: 'switching' }) };
          else if (timedOut) outcome = { err: new JobError(504, 'timeout', 'The AI took too long.', { stage: timedOut }) };
          else outcome = { err: new JobError(502, 'model_error', err.vllmStatus === 400 ? 'The model refused this request (too long, or a bad image).' : 'The AI could not be reached.') };
        } finally {
          clearTimeout(timer);
          clearTimeout(total);
          base.firstTokenMs = firstAt ? firstAt - startedAt : null;
          base.ms = Date.now() - startedAt;
          base.guard = guardLog.map(x => `${x.stage}:${x.result}${x.categories.length ? `(${x.categories.join('|')})` : ''}`).join(', ').slice(0, 300) || null;
          gen.result = { status: outcome && outcome.ok ? 'done' : 'error' };
          await logJob(pool, {
            ...base,
            status: outcome && outcome.ok ? (outcome.ok.finish_reason === 'length' ? 'length' : 'done') : 'failed',
            code: outcome && outcome.err ? outcome.err.code : null
          });
        }
      }
    });
    g.listeners.add((event) => {
      if (event.type !== 'done') return;
      clearTimeout(waitTimer);
      if (outcome && outcome.ok) resolve(outcome.ok);
      else if (outcome && outcome.err) reject(outcome.err);
      else {
        // Never started: waited longer than wait_s, or stopped in the queue.
        logJob(pool, { ...base, status: 'refused', code: 'busy', queueMs: Date.now() - askedAt });
        reject(new JobError(503, 'busy', 'The job waited longer than wait_s.', { retry_after_s: RETRY_S, reason: 'waited' }));
      }
    });
    waitTimer = setTimeout(() => { if (g.state === 'queued') gens.stop(g, 'timeout'); }, p.waitS * 1000);
    waitTimer.unref();
  });
}

module.exports = { run, status, parse, withDate, JobError };
