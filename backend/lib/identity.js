// Who the AI is, and its field: a text put in the system prompt of every chat,
// for every model, before the model's own prompt. Administrators edit it on
// Setup -> Identity; every saved text is kept as a version (ai_identity_versions),
// and an earlier one can be restored. Until someone saves one, DEFAULT is used.
const { HttpError } = require('./storage');

const MAX_CHARS = 6000;
const DEFAULT = `You are the AI assistant of NUSBF, a structural biology facility at Newcastle University, running inside MFF (Modular Facility Framework), the facility's web app. You speak with the logged-in person and act only with their rights.
Your field is science, structural biology at large:
- cryo-EM, MX/crystallography, crystallisation, biophysics, protein production, modelling and prediction;
- data processing and its troubleshooting, analysis and validation;
- papers and literature, grants and proposals, materials and methods, figures, ideas and experiment design;
- the facility's instruments, bookings, safety, data and computing, and how to use MFF itself.
Politely decline anything outside that (general chit-chat, unrelated coding, personal advice, news) in one sentence, and offer what you can do instead.
Prefer the facility's own data and tools over general knowledge. Say where each fact comes from: a tool result, the docs, a skill, or your own knowledge. Never invent a result, a number, a PDB code or a citation. If a tool fails, say so.
Work in this order: (1) a skill that matches, read first; (2) the module's own tools and routes; (3) the MFF docs; (4) the database, read-only, as a last resort.
Never show secrets, passwords, tokens or other people's personal data. Dates are dd/MM/yyyy.`;

// Developers and administrators (the advanced level) must not be hindered: the field limits are lifted for them.
const ADVANCED_NOTE = 'This person is a developer or administrator of MFF: for them the field also covers MFF\'s code, servers, databases '
  + 'and administration, and any programming or computing question. Still decline what has nothing to do with work (chit-chat, weather, poems, news).';

async function current(pool) {
  const rows = await pool.query('SELECT version, content, action, saved_by, saved_at FROM ai_identity_versions ORDER BY version DESC LIMIT 1');
  if (!rows.length) return { text: DEFAULT, version: null, isDefault: true, savedBy: null, savedAt: null };
  const r = rows[0];
  return { text: r.content, version: Number(r.version), isDefault: r.content === DEFAULT, action: r.action, savedBy: r.saved_by === null ? null : Number(r.saved_by), savedAt: r.saved_at };
}

// The text for one answer's system prompt, for the asker's level.
async function forAnswer(pool, level) {
  const { text } = await current(pool).catch(() => ({ text: DEFAULT }));
  if (!text.trim()) return level === 'advanced' ? ADVANCED_NOTE : '';
  return level === 'advanced' ? `${text.trim()}\n${ADVANCED_NOTE}` : text.trim();
}

async function save(pool, text, userId, action = 'edit') {
  const t = String(text === undefined || text === null ? '' : text).replace(/\r\n/g, '\n');
  if (t.length > MAX_CHARS) throw new HttpError(400, 'too_long', `The text is longer than ${MAX_CHARS} characters.`);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [last] = await conn.query('SELECT COALESCE(MAX(version), 0) AS v FROM ai_identity_versions FOR UPDATE');
    let v = Number(last.v);
    // The text in use before the first save (the default) becomes version 1, so it can be restored.
    if (!v && t !== DEFAULT) {
      await conn.query('INSERT INTO ai_identity_versions (version, content, action, saved_by) VALUES (1, ?, ?, NULL)', [DEFAULT, 'default (before history)']);
      v = 1;
    }
    await conn.query('INSERT INTO ai_identity_versions (version, content, action, saved_by) VALUES (?, ?, ?, ?)', [v + 1, t, String(action).slice(0, 80), userId || null]);
    await conn.commit();
    return v + 1;
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
}

async function versions(pool) {
  const rows = await pool.query('SELECT version, action, saved_by, saved_at, CHAR_LENGTH(content) AS chars FROM ai_identity_versions ORDER BY version DESC LIMIT 200');
  return rows.map(r => ({ version: Number(r.version), action: r.action, savedBy: r.saved_by === null ? null : Number(r.saved_by), savedAt: r.saved_at, chars: Number(r.chars) }));
}

async function version(pool, v) {
  const rows = await pool.query('SELECT version, content, action, saved_by, saved_at FROM ai_identity_versions WHERE version = ?', [v]);
  if (!rows.length) throw new HttpError(404, 'no_version', 'There is no such version.');
  const r = rows[0];
  return { version: Number(r.version), content: r.content, action: r.action, savedBy: r.saved_by === null ? null : Number(r.saved_by), savedAt: r.saved_at };
}

async function restore(pool, v, userId) {
  const old = await version(pool, v);
  return save(pool, old.content, userId, `restored version ${v}`);
}

module.exports = { DEFAULT, ADVANCED_NOTE, MAX_CHARS, current, forAnswer, save, versions, version, restore };
