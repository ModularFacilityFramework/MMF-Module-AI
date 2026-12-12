// Training-data bank routes (lib/trainingBank.js).
//
// Intake, the same body on both ways in:
// - MFF modules, through core as the person (callModule / callModuleAsUser; the module lists "ai"
//   in its manifest "optionalCalls"): /external/training/...; only the modules of
//   trainingBank.MODULE_CALLERS, each only for its own source app;
// - instrument apps through Nucleo (core's service token "nucleo", manifest serviceRoutes /internal):
//   /internal/training/..., registered in routes/internalRoutes.js with intake() below.
//   GET  <base>/schema                         -> what the bank takes (areas, sources, label kinds, limits)
//   POST <base>/uploads {bytes, sha256, type}  -> 201 {upload, chunkBytes, expiresInMinutes}
//   POST <base>/uploads/:id/chunks {index, data}  -> {upload, received, complete}
//   POST <base>/examples {schemaVersion, area, task, source, instrument, date, session, acquisition,
//                         label, labelledBy, autoLabel?, raw, marked?, blank?}
//                                              -> 201 {id, area, task, session, stripped, files} (200 + duplicate: true if sent before)
//   GET  <base>/examples/:id                   -> {id, area, task, session, status} (this source's own only)
//
// Page (manifest page "training"): /training/bank/...; Setup (page "setup"): /setup/training-bank.
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const multer = require('multer');
const bank = require('../lib/trainingBank');

function answer(res, err) {
  if (res.headersSent) { res.end(); return; }
  if (err instanceof bank.BankError || (err.status && err.code)) {
    if (err.retryAfter) res.set('Retry-After', String(err.retryAfter));
    res.status(err.status).json({ error: err.message, code: err.code, ...(err.retryAfter ? { retry_after_s: err.retryAfter } : {}) });
    return;
  }
  console.error(`[ai] training bank request failed: ${err.code || err.name}: ${err.message}`);
  res.status(500).json({ error: 'Something went wrong in the AI module.', code: 'internal' });
}
const wrap = fn => (req, res) => Promise.resolve(fn(req, res)).catch(err => answer(res, err));

// The intake routes under `base`, behind `guard`, which sets req.bankCaller.
function intake(router, coreApi, base, guard, via, jsonLimit) {
  const json = express.json({ limit: jsonLimit });
  router.get(`${base}/schema`, ...guard, (req, res) => res.json(bank.describe(via)));
  router.post(`${base}/uploads`, ...guard, json, wrap(async (req, res) => {
    res.status(201).json(await bank.startUpload(coreApi.pool, via, req.bankCaller, req.body));
  }));
  router.post(`${base}/uploads/:id/chunks`, ...guard, json, wrap(async (req, res) => {
    res.json(await bank.addChunk(coreApi.pool, via, req.bankCaller, req.params.id, req.body));
  }));
  router.post(`${base}/examples`, ...guard, ...(via === 'nucleo' ? [multipart(coreApi)] : []), json, wrap(async (req, res) => {
    const parts = req.bankParts || {};
    let r;
    try {
      const body = parts.meta !== undefined ? parseMeta(parts.meta) : req.body;
      r = await bank.addExample(coreApi, via, req.bankCaller, body, parts);
    } finally {
      await Promise.all([parts.raw, parts.marked].filter(Boolean).map(p => fs.promises.rm(p.path, { force: true }).catch(() => {})));
    }
    res.status(r.status).json(r.body);
  }));
  router.get(`${base}/examples/:id`, ...guard, wrap(async (req, res) => {
    res.json(await bank.exampleStatus(coreApi.pool, req.bankCaller, req.params.id));
  }));
}

// Nucleo may also send an example as multipart/form-data (up to 300 MB, written to disc as it
// arrives): a part "meta" (the example's JSON, without raw/marked data) and file parts "raw" and
// "marked" (optional). A part's type: the meta's raw.type / marked.type, else the part's own.
const PART_TYPES = ['image/png', 'image/tiff', 'image/jpeg', 'application/x-mrc'];
function multipart(coreApi) {
  return (req, res, next) => {
    if (!req.is('multipart/form-data')) { next(); return; }
    bank.uploadsFolder(coreApi.pool).then((dir) => {
      multer({
        storage: multer.diskStorage({ destination: dir, filename: (r, f, cb) => cb(null, `part-${crypto.randomUUID()}`) }),
        limits: { fileSize: bank.LIMITS.fileBytes, files: 2, fields: 1, fieldSize: 1024 * 1024, parts: 3 }
      }).fields([{ name: 'raw', maxCount: 1 }, { name: 'marked', maxCount: 1 }])(req, res, (err) => {
        const files = req.files || {};
        const got = {};
        for (const k of ['raw', 'marked']) {
          const f = files[k] && files[k][0];
          if (f) got[k] = { path: f.path, type: PART_TYPES.includes(f.mimetype) ? f.mimetype : null };
        }
        if (err) {
          for (const p of Object.values(got)) fs.promises.rm(p.path, { force: true }).catch(() => {});
          answer(res, err.code === 'LIMIT_FILE_SIZE' ? new bank.BankError(413, 'too_large', `A file is larger than ${bank.LIMITS.fileBytes} bytes.`) : new bank.BankError(400, 'bad_body', `The multipart body could not be read (${err.code || err.message}).`));
          return;
        }
        got.meta = req.body && typeof req.body.meta === 'string' ? req.body.meta : '';
        if (!got.raw) {
          for (const p of Object.values(got)) if (p && p.path) fs.promises.rm(p.path, { force: true }).catch(() => {});
          answer(res, new bank.BankError(400, 'bad_body', 'The multipart body needs a part "meta" and a file part "raw".'));
          return;
        }
        req.bankParts = got;
        next();
      });
    }).catch(err => answer(res, err));
  };
}
function parseMeta(text) {
  try { return JSON.parse(text); } catch (err) { throw new bank.BankError(400, 'bad_body', 'The part "meta" is not valid JSON.'); }
}

function buildTrainingBankRouter(coreApi) {
  const router = express.Router();

  // --- MFF modules, as the person -----------------------------------------------------------
  const fromModule = (req, res, next) => {
    const by = req.delegatedFrom || (req.user && req.user.backgroundBy) || null;
    if (!by || !bank.MODULE_CALLERS.includes(by)) {
      res.status(403).json({ error: `Only these modules may send training examples: ${bank.MODULE_CALLERS.join(', ')}.`, code: 'caller' });
      return;
    }
    req.bankCaller = by;
    next();
  };
  intake(router, coreApi, '/external/training', [coreApi.authenticateToken, fromModule], 'module', '1mb');

  // --- the page ----------------------------------------------------------------------------------
  const page = [coreApi.authenticateToken, coreApi.requirePage('training')];
  router.get('/training/bank/summary', ...page, wrap(async (req, res) => res.json(await bank.summary(coreApi.pool))));
  router.get('/training/bank/examples', ...page, wrap(async (req, res) => res.json(await bank.list(coreApi.pool, req.query || {}))));
  router.get('/training/bank/examples/:id', ...page, wrap(async (req, res) => res.json(await bank.getExample(coreApi.pool, req.params.id))));
  router.get('/training/bank/examples/:id/image/:which', ...page, wrap(async (req, res) => {
    if (!['raw', 'marked'].includes(req.params.which)) { res.status(404).json({ error: 'There is no such image.' }); return; }
    const img = await bank.image(coreApi.pool, req.params.id, req.params.which);
    res.set({ 'Content-Type': img.type, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'", 'Cache-Control': 'private, max-age=600', 'Content-Disposition': 'inline' });
    res.send(img.bytes);
  }));
  router.post('/training/bank/examples/:id/review', ...page, express.json({ limit: '16kb' }), wrap(async (req, res) => {
    const b = req.body || {};
    res.json(await bank.review(coreApi.pool, req.params.id, b.status, b.note, req.user.id));
  }));
  router.get('/training/bank/datasets', ...page, wrap(async (req, res) => res.json({ datasets: await bank.listDatasets(coreApi.pool) })));
  router.post('/training/bank/datasets', ...page, express.json({ limit: '16kb' }), wrap(async (req, res) => {
    res.status(201).json({ dataset: await bank.makeDataset(coreApi.pool, req.body, req.user.id) });
  }));

  // --- Setup: the folder on disc -------------------------------------------------------------------
  const setup = [coreApi.authenticateToken, coreApi.requirePage('setup')];
  router.get('/setup/training-bank', ...setup, wrap(async (req, res) => res.json(await bank.rootStatus(coreApi.pool))));
  router.put('/setup/training-bank', ...setup, express.json({ limit: '4kb' }), wrap(async (req, res) => {
    res.json(await bank.setRoot(coreApi.pool, (req.body || {}).root, req.user.id));
  }));
  return router;
}

module.exports = buildTrainingBankRouter;
module.exports.intake = intake;
