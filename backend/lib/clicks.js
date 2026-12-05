// The person's click on "Yes, queue it" for a cryoSPARC job plan, kept so the
// CryoEM module can check it itself before it starts the job. The AI backend
// writes a record only after its own check (cryoemTools.js: the person's latest
// message in that chat is exactly the choice, sent after the plan, within 15
// minutes, once) and sends cryoem the record's token with the start request.
// cryoem reads it once, as the same person, through
// GET /ai/external/clicks/:token (routes/externalRoutes.js).
const crypto = require('crypto');

const READ_WITHIN_MS = 15 * 60 * 1000;
const TOKEN_RE = /^[A-Za-z0-9_-]{20,128}$/;

async function record(pool, { userId, planId, chatId, answerId, confirmation, clickedAt }) {
  const token = crypto.randomBytes(32).toString('base64url');
  await pool.query(
    'INSERT INTO ai_click_confirmations (token, user_id, plan_id, chat_id, answer_id, confirmation, clicked_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [token, userId, String(planId).slice(0, 128), chatId || null, answerId || null, confirmation, new Date(clickedAt)]
  );
  return token;
}

// One read only, by the same person, within 15 minutes of the record; null otherwise.
async function take(pool, token, userId, by) {
  if (!TOKEN_RE.test(String(token || ''))) return null;
  const res = await pool.query(
    'UPDATE ai_click_confirmations SET used_at = NOW(3), used_by = ? WHERE token = ? AND user_id = ? AND used_at IS NULL AND created_at >= ?',
    [String(by || '').slice(0, 40), token, userId, new Date(Date.now() - READ_WITHIN_MS)]
  );
  const affected = Array.isArray(res) ? (res[0] && res[0].affectedRows) : res && res.affectedRows;
  if (affected !== 1) return null;
  const rows = await pool.query('SELECT user_id, plan_id, answer_id, confirmation, clicked_at FROM ai_click_confirmations WHERE token = ?', [token]);
  const r = (Array.isArray(rows[0]) ? rows[0] : rows)[0];
  if (!r) return null;
  return { userId: Number(r.user_id), planId: r.plan_id, confirmation: r.confirmation, clickedAt: new Date(r.clicked_at).toISOString(), answerId: r.answer_id };
}

module.exports = { record, take, TOKEN_RE };
