// Drafts another MFF module asks for, as a person (routes/externalRoutes.js).
// First kind: "methods", the Materials and methods text of a CryoEM experiment
// (the CryoEM module's "Write with AI").
//
// A draft is an ordinary answer of the chat, written into a chat in the
// person's own AI storage ("Methods draft: ..."), with the person's skills,
// tools, rights and safety checks, in the chat's queue. Only the tools that
// read records on this server are offered (answer.js, draft mode), and the
// model may not ask anything back. The table ai_drafts holds no text: only
// which chat, for which record, and its state.
//
// The module collects the text (GET) and then deletes the draft (DELETE), which
// moves the chat to the person's AI trash. A draft never collected goes the
// same way after KEEP_DAYS. A draft whose answer was lost (the backend was
// restarted while it was written) is reported as failed.
const { randomUUID } = require('crypto');
const storage = require('./storage');
const gens = require('./generations');
const tools = require('./tools');
const safety = require('./safety');
const skills = require('./skills');
const { getLimits } = require('./limits');
const { startAnswer, requireReady } = require('./answer');

const { HttpError } = storage;
const KEEP_DAYS = 30;
const KINDS = {
  methods: {
    command: 'methods',
    needs: 'cryoem_methods_facts',
    question: (ref, line) => `/methods experiment ${ref}${line ? ` line ${line}` : ''}`,
    title: (ref, line) => `Methods draft: experiment ${ref}${line ? `, line ${line}` : ''}`
  }
};
const REF_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const OPEN = ['queued', 'running'];

const iso = v => (v ? new Date(v).toISOString() : null);
function view(row, text) {
  return {
    id: row.id, kind: row.kind, experimentId: row.experiment_id, lineId: row.line_id || null, state: row.state,
    createdAt: iso(row.created_at), finishedAt: iso(row.finished_at),
    ...(text !== undefined && { text }), ...(row.error && { error: row.error })
  };
}

async function setState(pool, id, state, error = null) {
  const done = !OPEN.includes(state);
  await pool.query(`UPDATE ai_drafts SET state = ?, error = ?${done ? ', finished_at = NOW(3)' : ''} WHERE id = ? AND state IN (?)`,
    [state, error ? String(error).slice(0, 300) : null, id, OPEN]);
}

// The answer's final status -> the draft's state.
const stateOf = status => (status === 'done' ? 'done' : status === 'stopped' ? 'stopped' : 'failed');
const errorOf = (result) => {
  if (!result) return 'The draft could not be written.';
  if (result.status === 'blocked') return 'The safety check stopped this draft.';
  if (result.status === 'refused') return 'The AI refused this request.';
  return result.error || (result.status === 'done' ? null : 'The draft could not be written.');
};

function watch(pool, id, g) {
  g.listeners.add((ev) => {
    if (ev.type === 'start') setState(pool, id, 'running').catch(() => {});
    if (ev.type === 'done') {
      const st = stateOf(ev.result && ev.result.status);
      setState(pool, id, st, st === 'done' ? null : errorOf(ev.result)).catch(err => console.error(`[ai] draft state not saved: ${err.code || err.name}`));
    }
  });
}

async function create(coreApi, user, root, caller, body) {
  const b = body && typeof body === 'object' ? body : {};
  const kind = KINDS[b.kind];
  if (!kind) throw new HttpError(400, 'bad_kind', `kind: give one of ${Object.keys(KINDS).join(', ')}.`);
  const ref = String(b.experimentId ?? '');
  const line = b.lineId === undefined || b.lineId === null || b.lineId === '' ? null : String(b.lineId);
  if (!REF_RE.test(ref)) throw new HttpError(400, 'bad_experiment', 'experimentId: give 1 to 64 letters, digits, _ or -.');
  if (line !== null && !REF_RE.test(line)) throw new HttpError(400, 'bad_line', 'lineId: give 1 to 64 letters, digits, _ or -.');
  const pool = coreApi.pool;
  const level = await safety.levelFor(coreApi, user);
  if (!(await skills.byCommand(pool, level, kind.command).catch(() => null))) {
    throw new HttpError(409, 'skill_off', `The AI skill /${kind.command} is not switched on for this person (AI -> Setup -> Skills).`);
  }
  const offered = (await tools.forUser(coreApi, user, level)).map(t => t.definition.name);
  if (!offered.includes(kind.needs)) {
    throw new HttpError(409, 'tool_off', `The AI tool ${kind.needs} is not switched on for this person (AI -> Setup -> Tools).`);
  }
  // One draft at a time for the same record and person.
  const busy = await pool.query('SELECT id, generation_id FROM ai_drafts WHERE user_id = ? AND caller = ? AND experiment_id = ? AND line_id <=> ? AND state IN (?)',
    [user.id, caller, ref, line, OPEN]);
  for (const r of busy) {
    if (r.generation_id && gens.get(r.generation_id)) throw new HttpError(409, 'writing', 'A draft for this experiment is still being written.');
    await setState(pool, r.id, 'failed', 'The AI was restarted while this draft was written. Ask again.');
  }
  const limits = await getLimits(pool);
  await requireReady(coreApi);
  if (gens.activeForUser(user.id).length >= limits.perUserRunning) {
    throw new HttpError(429, 'one_at_a_time', 'The AI is still answering another question of this person. Try again when it has finished.');
  }
  const c = gens.counts();
  if (c.running >= limits.maxConcurrent && c.waiting >= limits.maxQueue) {
    throw new HttpError(503, 'queue_full', 'Too many people are asking the AI right now. Try again in a moment.');
  }
  const wait = gens.takeQuestion(user.id, limits);
  if (wait !== null) throw new HttpError(429, 'too_many', `This person has asked the AI too often in a short time. Try again in ${wait} seconds.`);

  const chat = await storage.createChat(root);
  const now = new Date().toISOString();
  await storage.append(root, chat.id, [{ id: randomUUID(), role: 'user', text: kind.question(ref, line), files: [], at: now, draftFor: caller }],
    { title: storage.cleanTitle(kind.title(ref, line)), titleSetBy: 'question' });
  const id = randomUUID();
  await pool.query('INSERT INTO ai_drafts (id, user_id, caller, kind, experiment_id, line_id, chat_id, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(3))',
    [id, user.id, caller, b.kind, ref, line, chat.id, 'queued']);
  const g = startAnswer(coreApi, { user, root, chatId: chat.id, think: false, limits, draft: true });
  watch(pool, id, g);
  await pool.query('UPDATE ai_drafts SET generation_id = ? WHERE id = ?', [g.id, id]);
  const [row] = await pool.query('SELECT * FROM ai_drafts WHERE id = ?', [id]);
  return view(row);
}

// A row still open whose answer is no longer in memory: the backend was restarted while it was written.
async function settle(pool, row) {
  if (!OPEN.includes(row.state)) return row;
  const g = row.generation_id ? gens.get(row.generation_id) : null;
  if (g && g.state !== 'finished') return row;
  if (g && g.result) {
    const st = stateOf(g.result.status);
    await setState(pool, row.id, st, st === 'done' ? null : errorOf(g.result));
  } else {
    await setState(pool, row.id, 'failed', 'The AI was restarted while this draft was written. Ask again.');
  }
  const [fresh] = await pool.query('SELECT * FROM ai_drafts WHERE id = ?', [row.id]);
  return fresh;
}

async function own(pool, user, caller, id) {
  if (!ID_RE.test(String(id))) throw new HttpError(404, 'not_found', 'No such draft.');
  const [row] = await pool.query('SELECT * FROM ai_drafts WHERE id = ? AND user_id = ? AND caller = ?', [id, user.id, caller]);
  if (!row) throw new HttpError(404, 'not_found', 'No such draft for this person.');
  return settle(pool, row);
}

// The "To check" list at the end, made again from every [to check: ...] in the text (the model's own list can miss some).
function toCheckList(text) {
  // The model's own lists: every "To check" heading with its lines, up to the next heading.
  const HEAD = /^\s*(?:#+\s+\S.*|\*\*[^*\n]+\*\*:?)\s*$/;
  const TO_CHECK = /^[#\s]*\**To check\**:?\**[ \t]*$/i;
  let skipping = false;
  const body = String(text).split('\n').filter((l) => {
    if (TO_CHECK.test(l)) { skipping = true; return false; }
    if (skipping && HEAD.test(l)) skipping = false;
    return !skipping;
  }).join('\n').replace(/\n{3,}/g, '\n\n').trimEnd();
  const items = [...new Set([...body.matchAll(/\[to check: ([^\]]+)\]/gi)].map(m => m[1].trim()))];
  return items.length ? `${body}\n\n**To check**\n${items.map(x => `- ${x}`).join('\n')}` : body;
}

// A methods text: nothing before its first heading (notes about tools), and an Acknowledgements part even when the
// facility's wording is not recorded, so the person sees it is missing.
const HEADING = /^\s*(?:#+\s+\S.*|\*\*[^*\n]+\*\*:?)\s*$/m;
function shape(text) {
  // Optional parts of the templates copied with their braces: gone when their value is missing, else kept without braces.
  let t = String(text).replace(/[ \t]?\{[^{}\n]*\[to check:[^\]]*\][^{}\n]*\}/gi, '').replace(/\{([^{}\n]*)\}/g, '$1').replace(/ +([,.;])/g, '$1');
  // Marks for optional values left hanging after a sentence (they are left out when not recorded), and the chat's notes.
  t = t.replace(/([.!?])[ \t]*((?:\**\[to check: (?:exposure time|frames(?: per movie)?|EER fractions|defocus step|dose rate)\]\**[ \t]*)+)(?=\n|$)/gi, '$1')
    .replace(/^\(Checked by the system[^\n]*\)[ \t]*$/gim, '').replace(/\n{3,}/g, '\n\n');
  const first = HEADING.exec(t);
  if (first && first.index > 0) t = t.slice(first.index);
  if (!/^\s*(?:#+\s*)?\**Acknowledge?ments?\**:?\s*$/im.test(t)) {
    const ack = '**Acknowledgements**\n\n**[to check: acknowledgement wording of the facility]**';
    const refs = /^\s*(?:#+\s*)?\**(?:References|To check)\**:?\s*$/im.exec(t);
    t = refs ? `${t.slice(0, refs.index).trimEnd()}\n\n${ack}\n\n${t.slice(refs.index).trimStart()}` : `${t.trimEnd()}\n\n${ack}`;
  }
  return t.trimStart();
}

// The draft's text: the last answer in its chat, without the "(Skill: ...)" line.
async function textOf(root, row) {
  const messages = await storage.readMessages(root, row.chat_id).catch(() => null);
  if (!messages) return null;
  const a = [...messages].reverse().find(m => m.role === 'assistant');
  return a ? toCheckList(shape(String(a.content || '').replace(/^\**[ \t]*\(Skill: [^)]+\)[ \t]*\**[ \t]*\n*/, '').trim())) : null;
}

async function get(coreApi, user, root, caller, id) {
  const row = await own(coreApi.pool, user, caller, id);
  if (row.state !== 'done') return view(row);
  const text = await textOf(root, row);
  if (text === null) return view({ ...row, state: 'failed', error: 'The draft\'s chat was deleted in the AI.' });
  return view(row, text);
}

async function list(coreApi, user, caller, experimentId) {
  const ref = String(experimentId ?? '');
  if (!REF_RE.test(ref)) throw new HttpError(400, 'bad_experiment', 'experimentId: give 1 to 64 letters, digits, _ or -.');
  const rows = await coreApi.pool.query('SELECT * FROM ai_drafts WHERE user_id = ? AND caller = ? AND experiment_id = ? ORDER BY created_at DESC LIMIT 20',
    [user.id, caller, ref]);
  const out = [];
  for (const r of rows) out.push(view(await settle(coreApi.pool, r)));
  return out;
}

async function trashChat(root, chatId) {
  try { await storage.deleteChat(root, chatId); } catch (err) { if (err.status !== 404) throw err; }
}

async function remove(coreApi, user, root, caller, id) {
  const row = await own(coreApi.pool, user, caller, id);
  const g = row.generation_id ? gens.get(row.generation_id) : null;
  if (g) await gens.stop(g, 'deleted');
  await trashChat(root, row.chat_id);
  await coreApi.pool.query('DELETE FROM ai_drafts WHERE id = ?', [row.id]);
}

// Hourly (cleanup.js): drafts never collected, after KEEP_DAYS -> their chat to the person's trash.
async function purge(coreApi, rootFor) {
  const rows = await coreApi.pool.query('SELECT id, user_id, chat_id, generation_id FROM ai_drafts WHERE created_at < NOW(3) - INTERVAL ? DAY', [KEEP_DAYS]);
  let n = 0;
  for (const r of rows) {
    try {
      const g = r.generation_id ? gens.get(r.generation_id) : null;
      if (g) await gens.stop(g, 'deleted');
      const root = await rootFor(Number(r.user_id));
      if (root) await trashChat(root, r.chat_id);
      await coreApi.pool.query('DELETE FROM ai_drafts WHERE id = ?', [r.id]);
      n += 1;
    } catch (err) {
      console.error(`[ai] old draft not removed: ${err.code || err.name}`);
    }
  }
  return n;
}

module.exports = { KINDS, KEEP_DAYS, create, get, list, remove, purge, textOf, toCheckList, shape };
