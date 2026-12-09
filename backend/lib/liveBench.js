// The live-turn benchmark: each case is one frame with the instrument's measurements and the
// answer expected from the skill. A case passes when the reply's action is one of the expected
// ones, a moving action points the right way (within 25 degrees of the measured offset) and is
// not stronger than the case allows, "done" matches, and the stop reason is an expected one.
// Run on the loaded model, one case at a time, thinking off, "low" or on; every case is a fresh
// one-turn session (no history). Stored per run in ai_live_bench_runs (no frames, no text).
//
// A locate skill (reply: locate, lib/locate.js) passes when "found" matches, the loop's centre is
// within 15 px or 15% of its expected width, the size within 25%, the kind and the crystal (within
// 25 px) as expected, and every expected problem is reported.
//
// Cases: backend/live-cases/<skill>/cases.json + frames (synthetic, invented frames shipped with
// the module). Recorded instrument frames are added in the same form when the instruments
// provide them.
const fs = require('fs');
const path = require('path');
const live = require('./live');
const locate = require('./locate');
const safety = require('./safety');
const { JobError } = require('./jobs');

const DIR = path.join(__dirname, '..', 'live-cases');
const NAME_RE = /^[a-z0-9-]{1,64}$/;
const THINK = ['off', 'low', 'on'];
let running = null;

function skillsWithCases() {
  if (!fs.existsSync(DIR)) return [];
  return fs.readdirSync(DIR).filter(d => NAME_RE.test(d) && fs.existsSync(path.join(DIR, d, 'cases.json'))).sort().map((d) => {
    const c = JSON.parse(fs.readFileSync(path.join(DIR, d, 'cases.json'), 'utf8'));
    return { skill: d, source: c.source || 'synthetic', cases: c.cases.length };
  });
}

function casesOf(skill) {
  const file = path.join(DIR, skill, 'cases.json');
  if (!NAME_RE.test(skill) || !fs.existsSync(file)) throw new JobError(404, 'no_cases', `There are no benchmark cases for ${skill}.`);
  const c = JSON.parse(fs.readFileSync(file, 'utf8'));
  return c.cases.map((x) => {
    const ext = path.extname(x.file).slice(1).toLowerCase().replace('jpg', 'jpeg');
    const data = fs.readFileSync(path.join(DIR, skill, path.basename(x.file))).toString('base64');
    return { ...x, url: `data:image/${ext};base64,${data}` };
  });
}

const angle = (a, b) => {
  const la = Math.hypot(a.dx, a.dy); const lb = Math.hypot(b.dx, b.dy);
  if (!la || !lb) return 180;
  const c = (a.dx * b.dx + a.dy * b.dy) / (la * lb);
  return Math.acos(Math.max(-1, Math.min(1, c))) * 180 / Math.PI;
};

// Does reply r meet the case's expectation? -> { pass, why }
function judge(c, r, spec, geo) {
  const e = c.expect || {};
  const type = r.action.type;
  if (e.actions && !e.actions.includes(type)) return { pass: false, why: `action ${type}, expected ${e.actions.join(' or ')}` };
  if (e.done !== undefined && Boolean(r.done) !== Boolean(e.done)) return { pass: false, why: `done ${r.done}, expected ${e.done}` };
  if (e.stop && !e.stop.includes(r.stop_reason)) return { pass: false, why: `stop_reason ${r.stop_reason}, expected ${e.stop.join(' or ')}` };
  if (spec.moves[type] !== undefined && (r.action.dx || r.action.dy)) {
    const o = geo.offsets[type];
    const a = o ? angle(r.action, o) : 180;
    if (a > 25) return { pass: false, why: `${type} points ${Math.round(a)} degrees off the measured offset` };
    if (e.max_gain !== undefined && r.action.gain > e.max_gain) return { pass: false, why: `gain ${r.action.gain}, at most ${e.max_gain} expected` };
  }
  if (spec.moves[type] !== undefined && !r.action.dx && !r.action.dy && e.actions && e.actions.length === 1 && e.actions[0] === type) {
    return { pass: false, why: `${type} without a step (${r.stop_reason || 'no reason'})` };
  }
  return { pass: true, why: '' };
}

// Does locate reply r meet the case's expectation? -> { pass, why }
function judgeLocate(c, r) {
  const e = c.expect || {};
  if (e.found !== undefined && r.found !== e.found) return { pass: false, why: `found ${r.found}, expected ${e.found}` };
  if (e.loop && r.loop) {
    const d = Math.hypot(r.loop.x - e.loop.x, r.loop.y - e.loop.y);
    if (d > Math.max(15, 0.15 * e.loop.width)) return { pass: false, why: `loop centre ${Math.round(d)} px off` };
  }
  if (e.size_um && r.size_um !== null && Math.abs(r.size_um - e.size_um) > 0.25 * e.size_um) return { pass: false, why: `size ${r.size_um} um, expected about ${e.size_um}` };
  if (e.kind && r.kind !== e.kind) return { pass: false, why: `kind ${r.kind}, expected ${e.kind}` };
  if (e.crystal !== undefined) {
    if (e.crystal && !r.crystal) return { pass: false, why: 'no crystal, one expected' };
    if (!e.crystal && r.crystal) return { pass: false, why: 'a crystal, none expected' };
    if (e.crystal && Math.hypot(r.crystal.x - e.crystal.x, r.crystal.y - e.crystal.y) > 25) return { pass: false, why: 'crystal more than 25 px off' };
  }
  const missing = (e.problems || []).filter(p => !r.problems.includes(p));
  if (missing.length) return { pass: false, why: `${missing.join(', ')} not reported` };
  return { pass: true, why: '' };
}

const answerOf = r => (r.found
  ? `${r.kind} at (${r.loop.x}, ${r.loop.y}), ${r.size_um === null ? '?' : r.size_um} um${r.crystal ? `, crystal at (${r.crystal.x}, ${r.crystal.y})` : ''}`
  : 'no loop') + (r.problems.length ? `; ${r.problems.join(', ')}` : '');

async function runLocate(coreApi, user, level, skill, c, think) {
  const input = {
    skill, instrument: 'benchmark', requestedBy: user.username, picture: { data: c.url, id: c.name },
    angles: c.angles || null, scale_um_per_px: c.scale_um_per_px || null, think: think === 'off' ? false : (think === 'low' ? 'low' : true)
  };
  const r = await locate.run(coreApi, { user, level, service: 'benchmark', input, bench: true });
  const j = judgeLocate(c, r);
  return { keyword: r.model, result: { case: c.name, note: c.note, pass: j.pass, why: j.why, answer: answerOf(r), ms: r.latency_ms } };
}

async function run(coreApi, user, body) {
  const b = body && typeof body === 'object' ? body : {};
  const skill = String(b.skill || '');
  const think = THINK.includes(b.think) ? b.think : 'off';
  if (running) throw new JobError(409, 'running', 'A live benchmark is already running.');
  const cases = casesOf(skill);
  const level = await safety.levelFor(coreApi, user);
  running = { skill, startedAt: Date.now() };
  const results = [];
  let keyword = null;
  try {
    const kind = (await live.liveSkill(coreApi.pool, level, skill)).spec.reply;
    for (const c of cases) {
      if (kind === 'locate') {
        const t0 = Date.now();
        try {
          const x = await runLocate(coreApi, user, level, skill, c, think);
          keyword = x.keyword;
          results.push(x.result);
        } catch (err) {
          results.push({ case: c.name, note: c.note, pass: false, why: `error: ${err.code || err.message}`, ms: Date.now() - t0 });
        }
        continue;
      }
      const s = await live.benchSession(coreApi, user, level, skill);
      keyword = s.keyword;
      const t0 = Date.now();
      const turnBody = { turn: 1, frames: [{ seq: 1, width: c.width, height: c.height, data: c.url }], measurements: c.measurements, state: {}, think: think === 'off' ? false : (think === 'low' ? 'low' : true) };
      try {
        const r = await live.runTurn(coreApi, s, turnBody);
        const geo = live.offsetsOf({ frames: [{ width: c.width, height: c.height }], measurements: c.measurements }, s.spec);
        const j = judge(c, r, s.spec, geo);
        results.push({ case: c.name, note: c.note, pass: j.pass, why: j.why, action: r.action, done: r.done, stop_reason: r.stop_reason, confidence: r.confidence, ms: r.latency_ms, observation: r.observation });
      } catch (err) {
        results.push({ case: c.name, note: c.note, pass: false, why: `error: ${err.code || err.message}`, ms: Date.now() - t0 });
      }
    }
  } finally {
    running = null;
  }
  const times = results.map(r => r.ms).filter(Number.isFinite).sort((a, b) => a - b);
  const pct = q => (times.length ? times[Math.min(times.length - 1, Math.floor(q * times.length))] : null);
  const summary = { skill, keyword, think, cases: results.length, passed: results.filter(r => r.pass).length, median_ms: pct(0.5), p95_ms: pct(0.95) };
  const ins = await coreApi.pool.query(
    'INSERT INTO ai_live_bench_runs (skill, keyword, think, cases, passed, median_ms, p95_ms, results_json, user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [skill, keyword, think, summary.cases, summary.passed, summary.median_ms, summary.p95_ms, JSON.stringify(results.map(r => ({ ...r, observation: undefined }))), user.id]
  );
  return { id: Number(ins.insertId), ...summary, results };
}

async function runs(pool) {
  const rows = await pool.query('SELECT id, skill, keyword, think, cases, passed, median_ms, p95_ms, results_json, user_id, created_at FROM ai_live_bench_runs ORDER BY id DESC LIMIT 100');
  return rows.map(r => ({
    id: Number(r.id), skill: r.skill, keyword: r.keyword, think: r.think, cases: r.cases, passed: r.passed,
    medianMs: r.median_ms, p95Ms: r.p95_ms, userId: Number(r.user_id), at: r.created_at, results: JSON.parse(r.results_json || '[]')
  }));
}

module.exports = { run, runs, skillsWithCases, judge, judgeLocate, isRunning: () => Boolean(running) };
