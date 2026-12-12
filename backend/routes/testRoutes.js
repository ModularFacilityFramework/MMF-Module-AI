// A test route for the coordinating session: one question to the live AI, as an administrator or
// developer, through the normal chat path (the same model, tools, skills, Setup switches, safety
// and per-person access as that person), answered with everything the answer used.
//
//   POST <api>/ai/test/ask   { question, asUser, think?, chatId? }
//   POST <api>/ai/test/live  { asUser, skill?, mode? }  opens a live session of that skill (default
//                            trackball-calibration) as asUser, exactly as an instrument does, and closes it at once:
//                            no turn, no frame, no instrument action. -> { ok, asUser, level, skill, model, ... } or
//                            { ok: false, status, code, message } (the code the instrument would get).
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
