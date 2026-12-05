// Routes other MFF modules call through core, as the person (callModule /
// callModuleAsUser). Only the CryoEM module, only for the person the record is about.
//
// GET /external/clicks/:token: the person's click on "Yes, queue it" for a cryoSPARC
// job plan (lib/clicks.js). Answers once, within 15 minutes; then 404.
const express = require('express');
const clicks = require('../lib/clicks');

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

  return router;
};
