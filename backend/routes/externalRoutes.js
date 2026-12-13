// Routes other MFF modules call through core, as the person (callModule /
// callModuleAsUser). Only the CryoEM module, only for the person the record is about.
//
// GET /external/clicks/:token: the person's instruction to run a cryoSPARC job or
// export (lib/clicks.js; kind "instruction", or "click" for the old "Yes, queue it").
// Answers once, within 15 minutes; then 404.
//
// Drafts (lib/drafts.js), the person's own only:
//   POST   /external/drafts                  {kind: "methods", experimentId, lineId?} -> 202 {draft}
//   GET    /external/drafts?experimentId=    -> {drafts: [...]} newest first
//   GET    /external/drafts/:id              -> {draft} (with text once done)
//   DELETE /external/drafts/:id              -> 204 (stops it if still being written; its chat goes to the AI trash)
//
// The AI's cryoSPARC runs (lib/cryoRuns.js): the CryoEM module wakes the AI when a step of a run ends, as the
// person whose run it is:
//   POST   /external/cryoem/run-events  {runId, project, workspace, datasetId, exportId, step: {n, kind, job, status, error, jobs?}}
//          -> 202 {stored, duplicate} once stored (handled afterwards); 404 for another person's run ends the retries.
const express = require('express');
const cryoRuns = require('../lib/cryoRuns');
const clicks = require('../lib/clicks');
const drafts = require('../lib/drafts');
const storage = require('../lib/storage');
const cleanup = require('../lib/cleanup');
const { readConfig } = require('../lib/config');

const CALLERS = ['cryoem'];

module.exports = function buildExternalRouter(coreApi) {
  const router = express.Router();
  const caller = req => req.delegatedFrom || (req.user && req.user.backgroundBy) || null;

  router.get('/external/clicks/:token', coreApi.authenticateToken, async (req, res) => {
    const by = caller(req);
    if (!by || !CALLERS.includes(by)) return res.status(403).json({ error: 'Only the CryoEM module may read this.' });
    if (!clicks.TOKEN_RE.test(req.params.token)) return res.status(404).json({ error: 'No such click.' });
    try {
      const click = await clicks.take(coreApi.pool, req.params.token, req.user.id, by);
      if (!click) return res.status(404).json({ error: 'No such click for this person, or it was already read or is too old.' });
      return res.json(click);
    } catch (err) {
      console.error(`[ai] click record could not be read: ${err.code || err.message}`);
      return res.status(500).json({ error: 'The click record could not be read.' });
    }
  });

  router.post('/external/cryoem/run-events', coreApi.authenticateToken, express.json({ limit: '256kb' }), async (req, res) => {
    if (caller(req) !== 'cryoem') return res.status(403).json({ error: 'Only the CryoEM module may send run events.' });
    try {
      res.status(202).json(await cryoRuns.receive(coreApi, req.user, req.body));
    } catch (err) {
      if (err.status === 403) return res.status(404).json({ error: 'No such run for this person.' });
      if (err.status) return res.status(err.status).json({ error: err.message });
      console.error(`[ai] cryoSPARC run event not stored: ${err.code || err.message}`);
      return res.status(500).json({ error: 'The run event could not be stored.' });
    }
  });

  // --- drafts ------------------------------------------------------------------

  const fail = (res, err) => {
    if (res.headersSent) { res.end(); return; }
    if (err.status) { res.status(err.status).json({ error: err.message, code: err.code || null }); return; }
    console.error(`[ai] draft request failed: ${err.code || err.name}`);
    res.status(500).json({ error: 'Something went wrong in the AI module.', code: 'internal' });
  };
  const wrap = fn => (req, res) => Promise.resolve(fn(req, res)).catch(err => fail(res, err));
  // Only a module on the list, as the person; and the person's own AI storage (the draft is a chat there).
  const fromModule = (req, res, next) => {
    const by = caller(req);
    if (!by || !CALLERS.includes(by)) { res.status(403).json({ error: 'Only the CryoEM module may use AI drafts.', code: 'caller' }); return; }
    req.draftCaller = by;
    next();
  };
  const withRoot = async (req, res, next) => {
    try {
      const ws = await coreApi.getUserWorkspacePath(req.user);
      if (!ws || !ws.active) throw new storage.HttpError(403, 'no_storage', 'This person has no server storage for the AI (Users & Groups -> server storage).');
      req.aiRoot = await storage.rootForWorkspace(ws, readConfig(coreApi).storageSubdir);
      cleanup.noteUser(coreApi.pool, req.user.id);
      next();
    } catch (err) { fail(res, err); }
  };
  const gate = [coreApi.authenticateToken, fromModule, withRoot];

  router.post('/external/drafts', ...gate, express.json({ limit: '16kb' }), wrap(async (req, res) => {
    res.status(202).json({ draft: await drafts.create(coreApi, req.user, req.aiRoot, req.draftCaller, req.body) });
  }));
  router.get('/external/drafts', ...gate, wrap(async (req, res) => {
    res.json({ drafts: await drafts.list(coreApi, req.user, req.draftCaller, req.query.experimentId) });
  }));
  router.get('/external/drafts/:id', ...gate, wrap(async (req, res) => {
    res.json({ draft: await drafts.get(coreApi, req.user, req.aiRoot, req.draftCaller, req.params.id) });
  }));
  router.delete('/external/drafts/:id', ...gate, wrap(async (req, res) => {
    await drafts.remove(coreApi, req.user, req.aiRoot, req.draftCaller, req.params.id);
    res.status(204).end();
  }));

  return router;
};
