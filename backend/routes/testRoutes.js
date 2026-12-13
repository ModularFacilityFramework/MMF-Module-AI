// A test route for the coordinating session: one question to the live AI, as an administrator or
// developer, through the normal chat path (the same model, tools, skills, Setup switches, safety
// and per-person access as that person), answered with everything the answer used.
//
//   POST <api>/ai/test/ask   { question, asUser, think?, chatId? }
//   POST <api>/ai/test/live  { asUser, skill?, mode? }  opens a live session of that skill (default
//                            trackball-calibration) as asUser, exactly as an instrument does, and closes it at once:
//                            no turn, no frame, no instrument action. -> { ok, asUser, level, skill, model, ... } or
//                            { ok: false, status, code, message } (the code the instrument would get).
//   POST <api>/ai/test/cryo-classes { asUser, project, job }  judges a completed 2D Classification's classes as asUser
//                            (vision model and numbers), queues nothing -> { decisions: [...], keep, limits, cryoem: {particles, problems}
//                            as cryoEM's class route sent them, text }
//   POST <api>/ai/test/cryo-event   { asUser, runId, project, workspace, step: {n, kind, job, status, jobs?} }
//                            hands the AI a run event exactly as the CryoEM module's wake-up does (the AI then acts on
//                            that run: it may queue Select 2D or 2D in it) -> { stored, duplicate }
//   POST <api>/ai/test/cryo-run     { asUser, runId }  the AI's side of a run: its row, events and class decisions
//   A whole run end to end: /test/ask asking for an export or 2D with carry on, then /test/ask with the same chatId
//   and the question "Yes, queue it" (the click).
//
// Core's access gate lets only a service token for the service "ai-test" through here (manifest
// "serviceRoutes"); the token is issued with --from local, so only the server itself reaches it.
// The route checks both again itself. The chat is saved in that person's own chat list, marked as
// a test ("test": true, title "Test: ...").
const express = require('express');
const { randomUUID } = require('crypto');
const manifest = require('../../module.manifest.json');
const { readConfig } = require('../lib/config');
const { getLimits } = require('../lib/limits');
const storage = require('../lib/storage');
const gens = require('../lib/generations');
const { startAnswer, requireReady } = require('../lib/answer');
const { POLICY_ROLES } = require('../lib/permissions');
const safety = require('../lib/safety');
const live = require('../lib/live');

const SERVICE = 'ai-test';
const LOOPBACK = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
const WAIT_MS = 20 * 60 * 1000;

class TestError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

// The answer's end: its result, once the generation has finished.
function finished(g) {
  if (g.state === 'finished') return Promise.resolve(g.result);
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve({ status: 'timeout', error: 'No answer within 20 minutes.' }), WAIT_MS);
    g.listeners.add((e) => { if (e.type === 'done') { clearTimeout(t); resolve(e.result); } });
  });
}

module.exports = function buildTestRouter(coreApi) {
  const router = express.Router();

  const reply = (res, err) => {
    if (res.headersSent) { res.end(); return; }
    if (err.status) { res.status(err.status).json({ error: { code: err.code || 'error', message: err.message } }); return; }
    console.error(`[ai] test request failed: ${err.code || err.name}`);
    res.status(500).json({ error: { code: 'internal', message: 'Something went wrong in the AI module.' } });
  };

  // The "ai-test" service token only, from the server itself.
  const testOnly = (req, res, next) => {
    if (coreApi.serviceTokens !== true || !req.service || req.service.name !== SERVICE || req.user) {
      reply(res, new TestError(401, 'unauthorized', 'The ai-test service token is needed here.'));
      return;
    }
    if (!LOOPBACK.includes(String(req.socket && req.socket.remoteAddress))) {
      reply(res, new TestError(403, 'not_local', 'Only the server itself may call this route.'));
      return;
    }
    next();
  };

  router.post('/test/ask', testOnly, (req, res) => {
    ask(req, req.body || {}).then(out => res.json(out)).catch(err => reply(res, err));
  });

  // A live session opened and closed straight away, as the instrument would open it.
  router.post('/test/live', testOnly, (req, res) => {
    liveCheck(req, req.body || {}).then(out => res.json(out)).catch(err => reply(res, err));
  });

  async function liveCheck(req, b) {
    if (typeof b.asUser !== 'string' || !/^[A-Za-z0-9._@-]{1,64}$/.test(b.asUser)) throw new TestError(400, 'bad_user', 'Give asUser, an MFF username.');
    const skill = b.skill === undefined ? 'trackball-calibration' : String(b.skill);
    const user = await coreApi.findServiceUser(req, { username: b.asUser });
    const roles = user ? await coreApi.getUserRoles(user).catch(() => []) : [];
    if (!user || !roles.some(r => POLICY_ROLES.includes(r))) throw new TestError(403, 'not_allowed', 'asUser must be an existing administrator or developer account.');
    const level = await safety.levelFor(coreApi, user);
    const base = { asUser: user.username, level, skill, mode: b.mode === undefined ? null : String(b.mode).slice(0, 40) };
    // The real request with the instrument's body: core's findServiceUser accepts only the service request itself
    // (a copy of it is refused, and open() then answers 403 forbidden).
    const own = req.body;
    req.body = { skill, instrument: 'ai-test', requestedBy: user.username, operator: 'ai-test (open and close only)' };
    let opened;
    try {
      opened = await live.open(coreApi, req);
    } catch (err) {
      if (!err.status) throw err;
      return { ok: false, ...base, status: err.status, code: err.code, message: err.message, ...(err.details && Object.keys(err.details).length ? { details: err.details } : {}) };
    } finally {
      req.body = own;
    }
    await live.close({ params: { id: opened.session }, service: req.service });
    return { ok: true, ...base, model: opened.model, actions: opened.actions.length, deadline_s: opened.deadline_s, thinking: opened.thinking, opened_and_closed: true };
  }

  // The AI's cryoSPARC runs (lib/cryoRuns.js), as an administrator or developer account.
  const cryoRuns = require('../lib/cryoRuns');
  async function testUser(req, b) {
    if (typeof b.asUser !== 'string' || !/^[A-Za-z0-9._@-]{1,100}$/.test(b.asUser)) throw new TestError(400, 'bad_user', 'Give asUser, an MFF username.');
    const user = await coreApi.findServiceUser(req, { username: b.asUser });
    const roles = user ? await coreApi.getUserRoles(user).catch(() => []) : [];
    if (!user || !roles.some(r => POLICY_ROLES.includes(r))) throw new TestError(403, 'not_allowed', 'asUser must be an existing administrator or developer account.');
    return user;
  }
  const uidOk = (v, re, what) => { const x = String(v || '').trim().toUpperCase(); if (!re.test(x)) throw new TestError(400, 'bad_' + what, `Give ${what} like ${what === 'project' ? 'P12' : 'J20'}.`); return x; };
  router.post('/test/cryo-classes', testOnly, (req, res) => (async () => {
    const b = req.body || {};
    const user = await testUser(req, b);
    const j = await cryoRuns.judge(coreApi, user.id, uidOk(b.project, /^P\d{1,6}$/, 'project'), uidOk(b.job, /^J\d{1,7}$/, 'job'));
    return { asUser: user.username, model: j.model, project: j.project, job: j.job, keep: j.decisions.filter(x => x.kept).map(x => x.number), limits: j.limits, cryoem: { particles: j.particles, problems: j.problems }, decisions: j.decisions, text: cryoRuns.decisionsText(j) };
  })().then(out => res.json(out)).catch(err => reply(res, err.status ? err : Object.assign(new TestError(502, err.code || 'failed', err.message)))));
  router.post('/test/cryo-event', testOnly, (req, res) => (async () => {
    const b = req.body || {};
    const user = await testUser(req, b);
    const { asUser, ...event } = b;
    return { asUser: user.username, ...(await cryoRuns.receive(coreApi, user, event)) };
  })().then(out => res.json(out)).catch(err => reply(res, err)));
  router.post('/test/cryo-run', testOnly, (req, res) => (async () => {
    const b = req.body || {};
    const user = await testUser(req, b);
    const run = await cryoRuns.runOf(coreApi.pool, String(b.runId || ''));
    if (!run || Number(run.user_id) !== Number(user.id)) throw new TestError(404, 'no_run', 'No such run of this person on the AI side.');
    const rows = r => (Array.isArray(r) && Array.isArray(r[0]) ? r[0] : r);
    const events = rows(await coreApi.pool.query('SELECT event_key, state, tries, note, received_at, handled_at FROM ai_cryo_run_events WHERE run_id = ? ORDER BY id', [run.run_id]));
    const decisions = rows(await coreApi.pool.query('SELECT project, job, class_number, kept, verdict, clarity, particles, resolution_a, reason FROM ai_cryo_class_decisions WHERE run_id = ? ORDER BY id', [run.run_id]));
    const iterations = rows(await coreApi.pool.query('SELECT stage, iteration, job, params, metrics, gain, decision, reason, gpu_seconds, created_at FROM ai_cryo_iterations WHERE run_id = ? ORDER BY id', [run.run_id]));
    return { asUser: user.username, run, events, iterations, decisions };
  })().then(out => res.json(out)).catch(err => reply(res, err)));

  async function ask(req, b) {
    const question = typeof b.question === 'string' ? b.question : '';
    if (!question.trim()) throw new TestError(400, 'no_question', 'Give the question.');
    if (typeof b.asUser !== 'string' || !/^[A-Za-z0-9._@-]{1,100}$/.test(b.asUser)) throw new TestError(400, 'bad_user', 'Give asUser, an MFF username.');
    // An existing account that may sign in and use this module, with core's administrator or developer role.
    const user = await coreApi.findServiceUser(req, { username: b.asUser });
    if (!user) throw new TestError(403, 'not_allowed', 'asUser must be an existing administrator or developer account.');
    const roles = await coreApi.getUserRoles(user).catch(() => []);
    if (!roles.some(r => POLICY_ROLES.includes(r))) throw new TestError(403, 'not_allowed', 'asUser must be an existing administrator or developer account.');

    // The person's own storage, as for their chats.
    const root = await storage.rootForWorkspace(await coreApi.getUserWorkspacePath(user), readConfig(coreApi).storageSubdir);
    const limits = await getLimits(coreApi.pool);
    if (Buffer.byteLength(question, 'utf8') > limits.maxPromptKB * 1024) throw new TestError(413, 'too_long', `A question can be at most ${limits.maxPromptKB} KB.`);
    await requireReady(coreApi);
    if (gens.activeForUser(user.id).length >= limits.perUserRunning) throw new TestError(429, 'one_at_a_time', 'This person already has an answer running.');
    const c = gens.counts();
    if (c.running >= limits.maxConcurrent && c.waiting >= limits.maxQueue) throw new TestError(503, 'queue_full', 'Too many people are asking the AI right now.');
    const wait = gens.takeQuestion(user.id, limits);
    if (wait !== null) throw new TestError(429, 'too_many', `This person has asked too many questions; again in ${wait} s.`);

    // A follow-up goes into an earlier test chat of the same person; else a new chat, marked as a test.
    let chat;
    if (b.chatId) {
      chat = await storage.getChat(root, String(b.chatId));
      if (!chat.test) throw new TestError(400, 'not_test_chat', 'chatId must be a test chat of this person.');
      if (gens.activeForChat(chat.id)) throw new TestError(409, 'answering', 'This chat is still answering.');
    } else {
      chat = await storage.createChat(root);
    }
    const t = storage.cleanTitle(`Test: ${question.split('\n').find(l => l.trim()) || ''}`);
    const q = { id: randomUUID(), role: 'user', text: question, files: [], at: new Date().toISOString() };
    await storage.append(root, chat.id, [q], b.chatId ? {} : { title: t.length > 60 ? `${t.slice(0, 59)}…` : t, titleSetBy: 'test', test: true });

    const startedAt = Date.now();
    const g = startAnswer(coreApi, { user, root, chatId: chat.id, think: b.think !== false, limits, trace: true });
    const result = await finished(g);
    const m = (result && result.message) || {};
    const modules = typeof coreApi.getModulesForUser === 'function' ? await coreApi.getModulesForUser(user).catch(() => []) : [];
    const version = id => ((modules || []).find(x => x.id === id) || {}).version || null;
    return {
      chatId: chat.id,
      asUser: user.username,
      level: await safety.levelFor(coreApi, user),
      status: result ? result.status : 'error',
      error: (result && result.error) || null,
      answer: m.content || '',
      notices: m.notices || [],
      ask: m.ask || null,
      skills: m.skills || [],
      tools: g.trace || [],
      model: m.model || null,
      keyword: m.keyword || null,
      usage: m.usage || null,
      timings: { totalMs: Date.now() - startedAt, answerMs: m.ms ?? null, queueMs: m.queueMs ?? null, firstTokenMs: m.firstTokenMs ?? null, reasoningMs: m.reasoningMs ?? null, safetyMs: m.safetyMs ?? null },
      versions: { ai: version('ai') || manifest.version, cryoem: version('cryoem') }
    };
  }

  return router;
};
