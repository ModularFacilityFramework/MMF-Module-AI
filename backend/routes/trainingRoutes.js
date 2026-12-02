// Training data pages (manifest page "training"; core's page access decides who
// may open them). The records live in Nucleo's AI training-data store (format 1,
// Nucleo 0.16.0): Nucleo writes and keeps every record, MFF stores nothing and
// only reads and reviews. Every call goes through core
// (coreApi.nucleo.training, manifest "nucleoTraining"), which signs it with
// MFF's service token and names the person in X-Nucleo-Actor.
// Records are never deleted: a wrong one is rejected.
const express = require('express');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA_RE = /^[0-9a-f]{64}$/;
const SIZES = ['256', '512', '1024', '2048'];
const LIST_KEYS = ['case', 'key', 'status', 'app', 'instrument', 'marked_by', 'complete', 'linked_to', 'rel', 'since', 'until', 'after', 'limit', 'full'];
const PATCH_KEYS = ['marks', 'score', 'score_label', 'class', 'subject', 'data', 'links', 'time'];
const VALIDATION = ['validated', 'rejected', 'unchecked'];

class HttpError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

module.exports = function buildTrainingRouter(coreApi) {
  const router = express.Router();
  const gate = [coreApi.authenticateToken, coreApi.requirePage('training')];
  const store = () => (coreApi.nucleo && coreApi.nucleo.training && typeof coreApi.nucleo.training.request === 'function' ? coreApi.nucleo.training : null);
  const wrap = fn => (req, res) => Promise.resolve(fn(req, res)).catch((err) => {
    if (err.status) return res.status(err.status).json({ error: err.message, code: err.code || null });
    console.error(`[ai] training request failed: ${err.code || err.name}`);
    return res.status(500).json({ error: 'Something went wrong in the AI module.' });
  });

  // Nucleo's answer or a clear error. The person is named by core from
  // requestedBy, which is always the caller (req.user), never chosen here.
  // A failure is { ok: false, reason (core's set), error, status?, code? (Nucleo's) }.
  const ask = async (req, method, path, { query, body } = {}) => {
    const s = store();
    if (!s) throw new HttpError(503, 'not_connected', 'The training-data store is not connected: this needs a newer MFF core (coreApi.nucleo.training).');
    const r = await s.request({ method, path, query, body, requestedBy: req.user });
    if (r && r.ok) return r.data;
    // Nucleo took the change but core could not read its answer (core >= 0.1.263):
    // the change is saved; the page reloads the record.
    if (r && method !== 'GET' && r.status >= 200 && r.status < 300) return { saved: true, reload: true };
    if (r && r.status === 413) throw new HttpError(413, 'too_large', 'This record is too large for Nucleo to take in one change. Ask an administrator.');
    const reason = (r && (r.code || r.reason)) || 'error';
    const text = {
      not_configured: 'MFF is not set up to reach Nucleo.',
      unreachable: 'Nucleo cannot be reached right now.',
      training_off: 'Nucleo\'s training-data store is switched off.',
      revision_conflict: 'Someone changed this record meanwhile. Reload it, then make your change again.',
      not_found: 'This record does not exist.'
    }[reason] || (r && r.error) || 'Nucleo refused the request.';
    const status = reason === 'revision_conflict' ? 409 : reason === 'not_found' ? 404 : (r && r.status >= 400 && r.status < 500 ? r.status : 502);
    throw new HttpError(status, reason, text);
  };
  const recordId = (v) => { if (!UUID_RE.test(String(v))) throw new HttpError(404, 'not_found', 'This record does not exist.'); return String(v).toLowerCase(); };

  router.get('/training/status', ...gate, wrap(async (req, res) => {
    if (!store()) return res.json({ connected: false, error: 'The training-data store is not connected: this needs a newer MFF core (coreApi.nucleo.training).' });
    try {
      const data = await ask(req, 'GET', '/cases');
      return res.json({ connected: true, cases: data.cases || [] });
    } catch (err) {
      if (!err.status) throw err;
      return res.json({ connected: false, error: err.message, code: err.code });
    }
  }));

  // Browse: Nucleo's summaries, newest first, a page at a time (next).
  router.get('/training/records', ...gate, wrap(async (req, res) => {
    const query = {};
    for (const [k, v] of Object.entries(req.query || {})) {
      if (typeof v !== 'string' || v === '' || v.length > 256) continue;
      if (LIST_KEYS.includes(k) || /^subject\.[A-Za-z0-9_]{1,40}$/.test(k)) query[k] = v;
    }
    query.limit = String(Math.min(500, Math.max(1, Number(query.limit) || 100)));
    res.json(await ask(req, 'GET', '/records', { query }));
  }));

  router.get('/training/records/:id', ...gate, wrap(async (req, res) => {
    const id = recordId(req.params.id);
    const [record, history] = await Promise.all([ask(req, 'GET', `/records/${id}`), ask(req, 'GET', `/records/${id}/history`)]);
    res.json({ record, history: history.history || [] });
  }));

  router.get('/training/records/:id/events', ...gate, wrap(async (req, res) => {
    const query = {};
    if (/^\d{1,9}$/.test(String(req.query.after || ''))) query.after = String(req.query.after);
    query.limit = String(Math.min(5000, Math.max(1, Number(req.query.limit) || 1000)));
    res.json(await ask(req, 'GET', `/records/${recordId(req.params.id)}/events`, { query }));
  }));

  router.get('/training/records/:id/revisions/:n', ...gate, wrap(async (req, res) => {
    if (!/^[1-9]\d{0,8}$/.test(req.params.n)) throw new HttpError(404, 'not_found', 'There is no such revision.');
    res.json(await ask(req, 'GET', `/records/${recordId(req.params.id)}/revisions/${req.params.n}`));
  }));

  // An image of a record, scaled by Nucleo; shown on the page only.
  router.get('/training/images/:sha', ...gate, wrap(async (req, res) => {
    const s = store();
    if (!s || typeof s.image !== 'function') throw new HttpError(503, 'not_connected', 'The training-data store is not connected.');
    if (!SHA_RE.test(req.params.sha)) throw new HttpError(404, 'not_found', 'There is no such image.');
    const max = SIZES.includes(String(req.query.max)) ? Number(req.query.max) : undefined;
    const r = await s.image(req.params.sha, { max, requestedBy: req.user });
    if (!r || !r.ok) throw new HttpError(r && r.reason === 'not_found' ? 404 : 502, (r && r.reason) || 'error', (r && r.error) || 'The image could not be read from Nucleo.');
    const type = ['image/jpeg', 'image/png', 'image/webp', 'image/tiff'].includes(r.type) ? r.type : 'application/octet-stream';
    res.set({ 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'", 'Cache-Control': 'private, max-age=3600', 'Content-Disposition': 'inline' });
    res.send(r.bytes);
  }));

  // A reviewer's edit (every PATCH from MFF is one): Nucleo sets the status to
  // "edited". Changed fields go at the top level; core refuses any other key.
  router.patch('/training/records/:id', ...gate, wrap(async (req, res) => {
    const b = req.body || {};
    if (!Number.isInteger(b.revision) || b.revision < 1) throw new HttpError(400, 'bad_revision', 'The revision of the record being edited is missing.');
    const id = recordId(req.params.id);
    const body = { revision: b.revision };
    for (const k of PATCH_KEYS) if (b[k] !== undefined) body[k] = b[k];
    if (typeof b.note === 'string' && b.note.trim()) body.note = b.note.trim().slice(0, 1000);
    // Large records (thousands of marks, megabytes) would not fit in a browser
    // request (core reads at most 1 MB), so the page sends a mark it did not
    // change as its index in the record at that revision; the full list is
    // rebuilt here from Nucleo's copy and sent on (core allows 4 MiB to Nucleo).
    if (Array.isArray(body.marks) && body.marks.some(m => typeof m === 'number')) {
      const current = await ask(req, 'GET', `/records/${id}`);
      if (current.revision !== b.revision) throw new HttpError(409, 'revision_conflict', 'Someone changed this record meanwhile. Reload it, then make your change again.');
      const old = current.marks || [];
      body.marks = body.marks.map((m) => {
        if (typeof m !== 'number') return m;
        if (!Number.isInteger(m) || m < 0 || m >= old.length) throw new HttpError(400, 'bad_marks', 'A mark refers to one that is not in this record.');
        return old[m];
      });
    }
    res.json(await ask(req, 'PATCH', `/records/${id}`, { body }));
  }));

  router.post('/training/records/:id/validation', ...gate, wrap(async (req, res) => {
    const b = req.body || {};
    if (!Number.isInteger(b.revision) || b.revision < 1) throw new HttpError(400, 'bad_revision', 'The revision of the record being checked is missing.');
    // Nucleo >= 0.20.0 takes a status, verdicts per image, or both.
    const viewsOnly = b.status === undefined && Array.isArray(b.images) && b.images.length > 0;
    if (!viewsOnly && !VALIDATION.includes(b.status)) throw new HttpError(400, 'bad_status', `The status must be one of: ${VALIDATION.join(', ')}.`);
    const body = { revision: b.revision, ...(viewsOnly ? {} : { status: b.status }) };
    if (typeof b.note === 'string' && b.note.trim()) body.note = b.note.trim().slice(0, 1000);
    // A verdict per image (per view of a multi-view episode): [{ index, status }].
    if (b.images !== undefined) {
      const ok = Array.isArray(b.images) && b.images.length <= 5000 && b.images.every(v => v && Number.isInteger(v.index) && v.index >= 0 && v.index < 5000
        && VALIDATION.includes(v.status) && (v.note === undefined || typeof v.note === 'string') && Object.keys(v).every(k => ['index', 'status', 'note'].includes(k)))
        && new Set(b.images.map(v => v.index)).size === b.images.length;
      if (!ok) throw new HttpError(400, 'bad_images', `Each view verdict needs an image index and a status (${VALIDATION.join(', ')}), once per image.`);
      if (b.images.length) {
        body.images = b.images.map(v => ({ index: v.index, status: v.status, ...(v.note && v.note.trim() ? { note: v.note.trim().slice(0, 500) } : {}) }));
      }
    }
    res.json(await ask(req, 'POST', `/records/${recordId(req.params.id)}/validation`, { body }));
  }));

  return router;
};
