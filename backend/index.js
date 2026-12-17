// Module entry point. mff-core's auto-loader (App_backend/src/core/services/moduleLoader.js)
// requires this file and calls register(coreApi) once at startup - see
// docs/MFF-Core_module-core-api.md for the full coreApi contract. This file is
// the ONLY place this module talks to core.
const express = require('express');
const manifest = require('../module.manifest.json');
const createPool = require('./config/database');
const buildPublicRouter = require('./routes/publicRoutes');
const buildChatRouter = require('./routes/chatRoutes');
const buildSetupRouter = require('./routes/setupRoutes');
const buildInternalRouter = require('./routes/internalRoutes');
const buildTestRouter = require('./routes/testRoutes');
const buildTrainingRouter = require('./routes/trainingRoutes');
const buildExternalRouter = require('./routes/externalRoutes');
const buildTrainingBankRouter = require('./routes/trainingBankRoutes');
const cleanup = require('./lib/cleanup');
const dates = require('./lib/dates');

module.exports = function register(coreApi) {
  // Day month year dates from core's shared formatter (core >= 0.1.247); older core: our own.
  dates.setCoreDates(coreApi.dates);
  // Core >= 0.1.343: no new process or worker once the backend is stopping.
  require('./lib/shutdown').init(coreApi);
  // This module's own database (credentials from core's .env), shadowing
  // core's pool so no route can touch core's tables by accident.
  const moduleApi = { ...coreApi, pool: createPool(coreApi) };
  const router = express.Router();
  // First: other programs' routes (service token only), before any user route.
  router.use(buildInternalRouter(moduleApi));
  // The coordinating session's test questions (service "ai-test", from the server itself).
  router.use(buildTestRouter(moduleApi));
  // Other modules, as the person (the CryoEM module reads a click record).
  router.use(buildExternalRouter(moduleApi));
  router.use(buildPublicRouter(moduleApi));
  router.use(buildChatRouter(moduleApi));
  router.use(buildSetupRouter(moduleApi));
  router.use(buildTrainingRouter(moduleApi));
  // The training-data bank: intake from MFF modules, its page and its Setup folder.
  router.use(buildTrainingBankRouter(moduleApi));
  cleanup.schedule(moduleApi);
  // AI's part of core's daily report: counts only (core >= 0.1.379; older core: nothing).
  require('./lib/dailyReport').register(coreApi, moduleApi);
  // The AI's cryoSPARC runs: events waiting for a retry, and any left by a restart.
  require('./lib/cryoRuns').schedule(moduleApi);
  // The module's own "who may switch the model" list is gone (core's page "switch" replaces it):
  // its stored row is removed once at start-up.
  // Likewise the skill groups that were always on (the chat's skill buttons are gone).
  setTimeout(() => moduleApi.pool.query("DELETE FROM ai_settings WHERE setting_key IN ('switchers', 'skills.alwaysOn')")
    .catch(err => console.error(`[ai] old settings not removed: ${err.code || err.message}`)), 5000).unref();
  // Ready-made instrument skills (TemControl, beam centring) added and switched on when missing.
  setTimeout(() => require('./lib/skills').addMissingReady(moduleApi.pool)
    .then((added) => {
      if (added.length) console.log(`[ai] ready-made skills added: ${added.join(', ')}`);
      if (added.updated && added.updated.length) console.log(`[ai] ready-made skills updated (never edited by a person): ${added.updated.join(', ')}`);
    })
    .catch(err => console.error(`[ai] ready-made skills not added: ${err.code || err.message}`)), 8000).unref();
  // The training bank's cryoEM pictures from before cryoEM 0.1.174 (clipped by the source) drawn again from their raw
  // images, at low CPU priority; the count is logged and kept in the setting trainingBank.remarkCryoem0174.
  setTimeout(() => require('./lib/trainingBank').remarkOld(moduleApi.pool)
    .then((r) => { if (r.examples) console.log(`[ai] training bank: cryoEM pictures redrawn ${r.redrawn}, already redrawn ${r.already}, skipped ${r.skipped}, failed ${r.failed}, of ${r.examples} from before cryoEM 0.1.174 (${r.seconds} s)`); })
    .catch(err => console.error(`[ai] training bank: cryoEM pictures not redrawn: ${err.code || err.message}`)), 120000).unref();
  // Tool servers named in MODULE_AI_MCP_SERVERS: added once, after start-up,
  // then tried again every 10 minutes until their default tools are in use.
  const preload = () => require('./lib/mcp').preload(moduleApi)
    .then((r) => { if (r.added.length || r.tools.length) console.log(`[ai] tool servers preloaded: ${r.added.join(', ') || '-'}; tools put in use: ${r.tools.length}`); })
    .catch(err => console.error(`[ai] tool servers could not be preloaded: ${err.message}`));
  setTimeout(preload, 90000).unref();
  setInterval(preload, 600000).unref();
  return {
    router,
    moduleId: manifest.id,
    label: manifest.label,
    version: manifest.version
  };
};
