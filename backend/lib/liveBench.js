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
// Saved records (source "saved"): a skill listed in STORE_CASES can also be run on records of
// Nucleo's training-data store (through core, as the person running it): the recorded picture and
// the operator's marks are the expected answer (see casesFromStore). Rejected records are left out.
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
// Live skills that can also run on saved records, and the store's case for them.
const STORE_CASES = { 'loop-locate': 'loop_centring' };
const SAVED_MAX = 200;

function skillsWithCases() {
  if (!fs.existsSync(DIR)) return [];
  return fs.readdirSync(DIR).filter(d => NAME_RE.test(d) && fs.existsSync(path.join(DIR, d, 'cases.json'))).sort().map((d) => {
    const c = JSON.parse(fs.readFileSync(path.join(DIR, d, 'cases.json'), 'utf8'));
    return { skill: d, source: 'module', label: c.source || 'synthetic', cases: c.cases.length };
  }).concat(Object.entries(STORE_CASES).map(([skill, kase]) => ({ skill, source: 'saved', label: kase, cases: null })));
}

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
// A mark's point or box in pixels of an image w x h.
function markPx(m, w, h) {
  const fx = m.units === 'px' ? 1 : w; const fy = m.units === 'px' ? 1 : h;
  if (m.kind === 'point' && num(m.x) !== null && num(m.y) !== null) return { x: m.x * fx, y: m.y * fy };
  if (m.kind === 'box' && [m.x, m.y, m.w, m.h].every(v => num(v) !== null)) {
    return { x: (m.x + m.w / 2) * fx, y: (m.y + m.h / 2) * fy, width: m.w * fx, height: m.h * fy };
  }
  return null;
}
const firstNum = (...vals) => vals.map(num).find(v => v !== null && v > 0) ?? null;

// Cases from the training store's records of `kase`: one per record, on the image the operator
// marked. Expected: a loop (any mark), the loop box (label "loop"), the crystal (point "crystal")
// and the operator's point ("centre", else "click"), with the kind and size when the record has them.
async function casesFromStore(coreApi, user, kase, limit) {
  const st = coreApi.nucleo && coreApi.nucleo.training;
  if (!st || typeof st.request !== 'function' || typeof st.image !== 'function') throw new JobError(503, 'not_connected', 'The training-data store is not connected (this needs core with coreApi.nucleo.training).');
  const r = await st.request({ method: 'GET', path: '/records', query: { case: kase, complete: 'true', full: 'true', limit: String(limit) }, requestedBy: user });
  if (!r || !r.ok) throw new JobError(502, (r && (r.code || r.reason)) || 'error', (r && r.error) || 'The training-data store could not be read.');
  const sharp = require('sharp');
  const out = [];
  for (const rec of (r.data && r.data.records) || []) {
    if (!rec || !Array.isArray(rec.images) || !rec.images.length || (rec.validation && rec.validation.status === 'rejected')) continue;
    const marks = Array.isArray(rec.marks) ? rec.marks : [];
    const at = marks.length && Number.isInteger(marks[0].image) ? marks[0].image : 0;
    const im = rec.images[at];
    if (!im || !im.sha256 || !(im.width > 0 && im.height > 0)) continue;
    const pic = await st.image(im.sha256, { requestedBy: user });
    if (!pic || !pic.ok) continue;
    let bytes = pic.bytes; let type = pic.type;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(type)) { bytes = await sharp(bytes).jpeg({ quality: 90 }).toBuffer(); type = 'image/jpeg'; }
    const mine = marks.filter(m => (Number.isInteger(m.image) ? m.image : 0) === at);
    const byLabel = l => mine.map(m => (m.label === l ? markPx(m, im.width, im.height) : null)).find(Boolean) || null;
    const meta = im.meta && typeof im.meta === 'object' ? im.meta : {};
    const data = rec.data && typeof rec.data === 'object' ? rec.data : {};
    const subject = rec.subject && typeof rec.subject === 'object' ? rec.subject : {};
    const angles = {};
    const src = meta.angles && typeof meta.angles === 'object' ? meta.angles : meta;
    for (const k of ['omega', 'kappa', 'phi', 'chi']) if (num(src[k]) !== null) angles[k] = src[k];
    const loop = byLabel('loop');
    const expect = { found: mine.length ? true : undefined };
    if (loop && loop.width) expect.loop = loop;
    const crystal = byLabel('crystal');
    if (crystal) expect.crystal = { x: crystal.x, y: crystal.y };
    const target = byLabel('centre') || byLabel('click');
    if (target) expect.target = { x: target.x, y: target.y };
    const kind = data.loop_kind || subject.loop_kind || null;
    if (typeof kind === 'string') expect.kind = kind;
    const size = firstNum(data.loop_size_um, subject.loop_size_um);
    if (size) expect.size_um = size;
    out.push({
      name: String(rec.key || rec.id).slice(0, 80), note: `${rec.marked_by || 'unknown'}, ${(rec.validation && rec.validation.status) || 'unchecked'}`,
      width: im.width, height: im.height, url: `data:${type};base64,${bytes.toString('base64')}`, angles,
      scale_um_per_px: firstNum(meta.um_per_px, meta.scale_um_per_px, data.um_per_px, data.scale_um_per_px, data.calibration && data.calibration.um_per_px),
      expect
    });
  }
  if (!out.length) throw new JobError(404, 'no_cases', `There are no usable ${kase} records in the training store yet.`);
  return out;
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
  if (e.target) {
    // The operator's point: the AI's crystal, or the loop's centre when it saw no crystal.
    const p = r.crystal || r.loop;
    if (!p) return { pass: false, why: 'nothing to centre on' };
    const d = Math.hypot(p.x - e.target.x, p.y - e.target.y);
    const tol = Math.max(25, 0.1 * (r.loop ? r.loop.width : 0));
    if (d > tol) return { pass: false, why: `${Math.round(d)} px from the operator's point (at most ${Math.round(tol)})` };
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
  const p = r.crystal || r.loop;
  const off = c.expect && c.expect.target && p ? Math.round(Math.hypot(p.x - c.expect.target.x, p.y - c.expect.target.y)) : undefined;
  return { keyword: r.model, result: { case: c.name, note: c.note, pass: j.pass, why: j.why, answer: answerOf(r), off_px: off, ms: r.latency_ms } };
}

async function run(coreApi, user, body) {
  const b = body && typeof body === 'object' ? body : {};
  const skill = String(b.skill || '');
  const think = THINK.includes(b.think) ? b.think : 'off';
  const source = b.source === 'saved' ? 'saved' : 'module';
  if (source === 'saved' && !STORE_CASES[skill]) throw new JobError(400, 'bad_request', `${skill} has no saved records to run on.`);
  if (running) throw new JobError(409, 'running', 'A live benchmark is already running.');
  const cases = source === 'module' ? casesOf(skill) : null;
  const level = await safety.levelFor(coreApi, user);
  running = { skill, startedAt: Date.now() };
  const results = [];
  let keyword = null;
  try {
    const kind = (await live.liveSkill(coreApi.pool, level, skill)).spec.reply;
    const limit = Math.min(SAVED_MAX, Math.max(1, Number.isInteger(b.limit) ? b.limit : 50));
    const list = cases || await casesFromStore(coreApi, user, STORE_CASES[skill], limit);
    for (const c of list) {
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
  const summary = { skill, source, keyword, think, cases: results.length, passed: results.filter(r => r.pass).length, median_ms: pct(0.5), p95_ms: pct(0.95) };
  const ins = await coreApi.pool.query(
    'INSERT INTO ai_live_bench_runs (skill, source, keyword, think, cases, passed, median_ms, p95_ms, results_json, user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [skill, source, keyword, think, summary.cases, summary.passed, summary.median_ms, summary.p95_ms, JSON.stringify(results.map(r => ({ ...r, observation: undefined }))), user.id]
  );
  return { id: Number(ins.insertId), ...summary, results };
}

async function runs(pool) {
  const rows = await pool.query('SELECT id, skill, source, keyword, think, cases, passed, median_ms, p95_ms, results_json, user_id, created_at FROM ai_live_bench_runs ORDER BY created_at DESC, id DESC LIMIT 100');
  return rows.map(r => ({
    id: Number(r.id), skill: r.skill, source: r.source || 'module', keyword: r.keyword, think: r.think, cases: r.cases, passed: r.passed,
    medianMs: r.median_ms, p95Ms: r.p95_ms, userId: Number(r.user_id), at: r.created_at, results: JSON.parse(r.results_json || '[]')
  }));
}

module.exports = { run, runs, skillsWithCases, casesFromStore, markPx, judge, judgeLocate, isRunning: () => Boolean(running) };
