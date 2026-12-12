// Routes for other programs, not people: Nucleo's AI jobs (lib/jobs.js).
// Core's access gate lets only a service token through here (manifest
// "serviceRoutes", core >= 0.1.238) and sets req.service; there is no
// req.user. Every route also checks req.service itself: an older core ignores
// the manifest key and would let a signed-in person through without it.
const express = require('express');
const jobs = require('../lib/jobs');
const live = require('../lib/live');
const locate = require('../lib/locate');
const { intake } = require('./trainingBankRoutes');

const SERVICE = 'nucleo';

module.exports = function buildInternalRouter(coreApi) {
  const router = express.Router();

  const reply = (res, err) => {
    if (res.headersSent) { res.end(); return; }
    if (err instanceof jobs.JobError) {
      if (err.details && err.details.retry_after_s) res.set('Retry-After', String(err.details.retry_after_s));
      res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
      return;
    }
    console.error(`[ai] internal request failed: ${err.code || err.name}`);
    res.status(500).json({ error: { code: 'internal', message: 'Something went wrong in the AI module.', details: {} } });
  };

  // Only the named service, signed in by core's service token.
  const serviceOnly = (req, res, next) => {
    if (coreApi.serviceTokens !== true || !req.service || req.service.name !== SERVICE || req.user) {
      reply(res, new jobs.JobError(401, 'unauthorized', 'A service token is needed here.'));
      return;
    }
    next();
  };

  router.post('/internal/complete', serviceOnly, (req, res) => {
    jobs.run(coreApi, req).then(answer => res.json(answer)).catch(err => reply(res, err));
  });
  router.get('/internal/status', serviceOnly, (req, res) => {
    jobs.status(coreApi).then(s => res.json(s)).catch(err => reply(res, err));
  });
  // Live camera sessions (lib/live.js): open, one turn per decision, state, close.
  const json = express.json({ limit: '40mb' });
  router.post('/internal/live', serviceOnly, json, (req, res) => {
    live.open(coreApi, req).then(s => res.status(201).json(s)).catch(err => reply(res, err));
  });
  router.post('/internal/live/:id/turns', serviceOnly, json, (req, res) => {
    live.turn(coreApi, req).then(r => res.json(r)).catch(err => reply(res, err));
  });
  router.get('/internal/live/:id', serviceOnly, (req, res) => {
    try { res.json(live.get(req)); } catch (err) { reply(res, err); }
  });
  router.delete('/internal/live/:id', serviceOnly, (req, res) => {
    live.close(req).then(() => res.status(204).end()).catch(err => reply(res, err));
  });
  // Locate in one picture (lib/locate.js): no session.
  router.post('/internal/locate', serviceOnly, json, (req, res) => {
    locate.locate(coreApi, req).then(r => res.json(r)).catch(err => reply(res, err));
  });
  // Training-data bank intake for instrument apps, relayed by Nucleo (routes/trainingBankRoutes.js).
  // The source app named in each example decides what it may send; Nucleo may relay any of them.
  const asNucleo = (req, res, next) => { req.bankCaller = SERVICE; next(); };
  intake(router, coreApi, '/internal/training', [serviceOnly, asNucleo], 'nucleo', '40mb');
  // Anything else under /internal: not found, in the same error format.
  router.all(/^\/internal(\/|$)/, serviceOnly, (req, res) => reply(res, new jobs.JobError(404, 'not_found', 'There is no such route.')));
  return router;
};
