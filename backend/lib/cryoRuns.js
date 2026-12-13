// The AI's own cryoSPARC runs: after the person's one click on an export or job plan with "carry on", the CryoEM
// module keeps a RUN and wakes the AI when a step of it ends (POST /ai/external/cryoem/run-events). The AI then
// decides the next step itself, without asking:
//   2D Classification completed -> judge each class (the vision model's view of the class average and the numbers),
//   queue Select 2D with the classes kept and the reason for each; Select 2D completed -> a second 2D Classification
//   on the kept particles (first round only), or finish the run (second round). Any failure: stop and report.
// Every decision and the run's end are written into the chat the run was started from, and each class decision is
// kept in ai_cryo_class_decisions with its reason.
const { randomUUID } = require('crypto');
const vllm = require('./vllm');
const storage = require('./storage');
const { readConfig } = require('./config');

const BATCH = 10;                       // class images per vision request
const MIN_PARTICLES = 50;               // a class with fewer particles is never kept
const SHARE_OF_MEDIAN = 0.2;            // ... nor one below this share of the median of the particle classes
const RES_CAP_A = 25;                   // ... nor one worse than this
const RES_FACTOR = 1.5;                 // ... or than 1.5 x the best particle class (at least best + 5 Å)
const RES_MARGIN_A = 5;
const MIN_CLARITY = 2;                  // the vision model's clarity, 0-3: 2 = clear structure
const FAINT_RES_FACTOR = 1.25;          // a particle the picture shows only faintly (clarity 1, often a side view) is kept
const FAINT_RES_MARGIN_A = 2;           // only with strong numbers: resolution within 1.25 x the best (at least best + 2 Å)
const VERDICTS = ['particle', 'ice', 'carbon', 'aggregate', 'noise', 'unclear'];
const RETRY_MS = 3 * 60 * 1000;         // an event that could not be handled (model being changed...) is tried again
const MAX_TRIES = 10;

const rowsOf = r => (Array.isArray(r) && Array.isArray(r[0]) ? r[0] : r);
const nnum = x => (x === null || x === undefined || x === '' || !Number.isFinite(Number(x)) ? null : Number(x));
const fmtInt = n => (n === null ? '?' : Math.round(n).toLocaleString('en-GB'));

let cryo = null; // lib/cryoemTools.js (loaded late: it requires nothing from here)
const cryoCall = (coreApi, userId, method, path, opts) => {
  if (!cryo) cryo = require('./cryoemTools');
  return cryo.call({ coreApi, userId }, method, path, opts);
};

// --- the class judge ------------------------------------------------------------------------------------

const JUDGE_RULES = 'You look at 2D class averages from cryo-EM (cryoSPARC 2D Classification). For each image say what it shows:\n'
  + '- particle: a real particle: a clear, compact shape with internal structure (domains, secondary structure, symmetry), '
  + 'whatever its view (top, side, tilted);\n'
  + '- ice: a smooth disc, ring or blob without internal detail, crystalline ice or ice contamination;\n'
  + '- carbon: a straight or curved edge, a gradient across the box, a hole edge;\n'
  + '- aggregate: several particles stuck together, a large dark mass filling the box, a shape far too big for one particle;\n'
  + '- noise: no shape, grainy, featureless, a nearly empty box;\n'
  + '- unclear: something, but too faint or blurred to tell.\n'
  + 'clarity: 0 nothing; 1 faint or blurred, the shape hard to make out; 2 a distinct shape with visible features (a ring, lobes, domains, '
  + 'an outline with density inside); 3 sharp with fine detail. A particle class seen from an unusual view (a side view, two lobes) is still '
  + 'a particle. Judge each image on its own: never compare it with the other images, and a class that looks like another one gets the same '
  + 'verdict and clarity. Do not guess from the class number. note: at most 12 words on what you see. '
  + 'centred: false only when the shape sits clearly off the middle of the box or is cut by its edge.';

function judgeSchema(numbers) {
  return {
    type: 'object',
    properties: {
      classes: {
        type: 'array', minItems: numbers.length, maxItems: numbers.length,
        items: {
          type: 'object',
          properties: {
            number: { type: 'integer', enum: numbers },
            verdict: { type: 'string', enum: VERDICTS },
            clarity: { type: 'integer', minimum: 0, maximum: 3 },
            note: { type: 'string', maxLength: 120 },
            centred: { type: 'boolean' }
          },
          required: ['number', 'verdict', 'clarity', 'note', 'centred']
        }
      }
    },
    required: ['classes']
  };
}

// A class average as the model sees it: enlarged to 256 px (a 128 px average is only a few of the model's image
// patches), contrast stretched as cryoSPARC shows it. The original when it cannot be read.
const SEE_PX = 256;
async function pngUrl(png) {
  const raw = String(png).replace(/^data:image\/[a-z]+;base64,/, '');
  try {
    const sharp = require('sharp');
    const out = await sharp(Buffer.from(raw, 'base64'), { limitInputPixels: 4096 * 4096 }).greyscale().normalise()
      .resize(SEE_PX, SEE_PX, { fit: 'contain', kernel: 'cubic', background: { r: 0, g: 0, b: 0 } }).png().toBuffer();
    return `data:image/png;base64,${out.toString('base64')}`;
  } catch (err) {
    return `data:image/png;base64,${raw}`;
  }
}

// One vision request for a batch of classes: [{number, verdict, clarity, note}].
async function seeBatch(o, batch) {
  const content = [];
  for (const c of batch) content.push({ type: 'text', text: `Class ${c.number}:` }, { type: 'image_url', image_url: { url: await pngUrl(c.png) } });
  content.push({ type: 'text', text: `Judge each of these ${batch.length} class averages (classes ${batch.map(c => c.number).join(', ')}). Answer with the JSON only.` });
  const body = {
    model: o.vllm.modelId,
    messages: [{ role: 'system', content: JUDGE_RULES }, { role: 'user', content }],
    max_tokens: 120 * batch.length + 200, temperature: 0,
    structured_outputs: { json: judgeSchema(batch.map(c => c.number)) }
  };
  if ((o.model ? o.model.capabilities : []).includes('thinking')) body.chat_template_kwargs = { enable_thinking: false };
  let text = '';
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 180000);
  try {
    await vllm.streamChat(o.cfg, body, { signal: abort.signal, onDelta: (d) => { if (d.content) text += d.content; } });
  } finally { clearTimeout(timer); }
  const at = text.indexOf('</think>');
  if (at >= 0) text = text.slice(at + 8);
  const parsed = JSON.parse(text.trim().replace(/^```(?:json)?|```$/g, ''));
  const got = new Map();
  for (const x of parsed.classes || []) {
    const n = Number(x.number);
    if (!batch.some(c => c.number === n) || got.has(n)) continue;
    got.set(n, { verdict: VERDICTS.includes(x.verdict) ? x.verdict : 'unclear', clarity: Math.max(0, Math.min(3, Number(x.clarity) || 0)), centred: x.centred !== false, note: String(x.note || '').slice(0, 120) });
  }
  return got;
}

// The decision rule (the user's): keep a class that shows a real particle (clear structure; not ice, carbon edge,
// aggregate or noise) with a reasonable resolution and particle count. Pure: classes [{number, particles,
// resolutionA, vision: {verdict, clarity, note}}] -> [{number, kept, reason, ...}] and the limits used.
function decide(classes, { lenient = false } = {}) {
  const isParticle = c => c.vision && c.vision.verdict === 'particle' && c.vision.clarity >= MIN_CLARITY;
  const good = classes.filter(isParticle);
  const res = good.map(c => nnum(c.resolutionA)).filter(x => x !== null && x > 0);
  const best = res.length ? Math.min(...res) : null;
  const resLimit = best === null ? RES_CAP_A : Math.min(RES_CAP_A, Math.max(best * RES_FACTOR, best + RES_MARGIN_A));
  const counts = good.map(c => nnum(c.particles)).filter(x => x !== null).sort((a, b) => a - b);
  const median = counts.length ? (counts.length % 2 ? counts[(counts.length - 1) / 2] : (counts[counts.length / 2 - 1] + counts[counts.length / 2]) / 2) : null;
  const minParticles = Math.max(MIN_PARTICLES, median === null ? 0 : Math.round(SHARE_OF_MEDIAN * median));
  const faintLimit = best === null ? null : Math.min(resLimit, Math.max(best * FAINT_RES_FACTOR, best + FAINT_RES_MARGIN_A));
  const limits = { resolutionA: Math.round(resLimit * 10) / 10, faintResolutionA: faintLimit === null ? null : Math.round(faintLimit * 10) / 10, bestResolutionA: best, minParticles, medianParticles: median };
  const out = classes.map((c) => {
    const v = c.vision || { verdict: 'unclear', clarity: 0, note: 'not seen' };
    const p = nnum(c.particles);
    const r = nnum(c.resolutionA);
    const nums = `${fmtInt(p)} particles, ${r === null ? 'resolution ?' : `${r.toFixed(1)} Å`}`;
    const seen = `vision: ${v.verdict}, clarity ${v.clarity}${v.note ? ` (${v.note})` : ''}`;
    let why = null;
    if (v.verdict !== 'particle') why = `not a particle (${v.verdict})`;
    else if (v.clarity < 1) why = 'no structure seen (clarity 0 of 3)';
    else if (v.clarity < MIN_CLARITY && !lenient && (r === null || faintLimit === null || r > faintLimit)) why = `structure faint (clarity ${v.clarity} of 3) and the numbers not strong enough to keep it (resolution ${r === null ? '?' : `${r.toFixed(1)} Å`}, needs ${faintLimit === null ? 'a known resolution' : `${limits.faintResolutionA} Å or better`})`;
    else if (p !== null && p < minParticles) why = `too few particles (${fmtInt(p)}, at least ${fmtInt(minParticles)})`;
    else if (r !== null && r > resLimit) why = `resolution ${r.toFixed(1)} Å worse than the limit ${limits.resolutionA} Å`;
    const kept = !why;
    const how = v.clarity < MIN_CLARITY ? (lenient ? 'a particle seen faintly, kept while junk is removed (it may be a rare view)' : 'a particle seen faintly, kept on its strong numbers') : 'real particle';
    return { number: c.number, particles: p, resolutionA: r, verdict: v.verdict, clarity: v.clarity, centred: v.centred !== false, note: v.note, kept, reason: kept ? `kept: ${how}, ${nums}; ${seen}` : `dropped: ${why}; ${nums}; ${seen}` };
  });
  return { decisions: out, limits };
}

// Reads a completed 2D Classification's classes (with their images) as the person, shows each image to the vision
// model, and decides. Throws (with err.code) when the classes or the vision model cannot be had.
async function judge(coreApi, userId, project, job, { lenient = false } = {}) {
  const d = await cryoCall(coreApi, userId, 'GET', `/external/cryosparc/projects/${encodeURIComponent(project)}/jobs/${encodeURIComponent(job)}/classes`);
  const classes = (d.classes || []).map(c => ({ number: Number(c.number), particles: c.particles, resolutionA: c.resolutionA, png: c.png })).filter(c => Number.isInteger(c.number));
  if (!classes.length) throw Object.assign(new Error(`${project} ${job}: no 2D classes were returned (is it a completed 2D Classification?)`), { code: 'no_classes' });
  const { requireReady } = require('./answer');
  let o;
  try { o = await requireReady(coreApi); } catch (err) { throw Object.assign(new Error('the AI model is not ready (being changed or down)'), { code: 'model_busy', retry: true }); }
  if (!(o.model ? o.model.capabilities : []).includes('vision')) throw Object.assign(new Error(`the loaded model (${o.keyword}) cannot read images`), { code: 'no_vision', retry: true });
  const seen = new Map();
  const withImage = classes.filter(c => c.png);
  for (let i = 0; i < withImage.length; i += BATCH) {
    const batch = withImage.slice(i, i + BATCH);
    let got;
    try { got = await seeBatch(o, batch); } catch (err) {
      try { got = await seeBatch(o, batch); } catch (err2) { throw Object.assign(new Error(`the vision model could not judge classes ${batch.map(c => c.number).join(', ')} (${err2.message})`), { code: 'vision_failed', retry: true }); }
    }
    for (const [n, v] of got) seen.set(n, v);
  }
  const { decisions, limits } = decide(classes.map(c => ({ ...c, vision: seen.get(c.number) || (c.png ? { verdict: 'unclear', clarity: 0, note: 'the vision model gave no answer' } : { verdict: 'unclear', clarity: 0, note: 'no image' }) })), { lenient });
  // cryoEM's own account of the counts (the total it read and why a count failed), kept as received
  const problems = Array.isArray(d.problems) ? d.problems.map(String) : [];
  return { project: d.project || project, job: d.uid || job, workspace: d.workspace || null, decisions, limits, model: o.keyword, particles: d.particles === undefined ? null : d.particles, problems };
}

async function saveDecisions(pool, userId, runId, j) {
  const at = new Date();
  for (const x of j.decisions) {
    await pool.query('INSERT INTO ai_cryo_class_decisions (run_id, user_id, project, job, class_number, kept, verdict, clarity, particles, resolution_a, reason, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [runId || null, userId, j.project, j.job, x.number, x.kept ? 1 : 0, x.verdict, x.clarity, x.particles, x.resolutionA, x.reason.slice(0, 1000), at]);
  }
}

function decisionsText(j) {
  const kept = j.decisions.filter(x => x.kept);
  const noCounts = j.decisions.length > 0 && j.decisions.every(x => x.particles === null);
  const kParticles = noCounts ? null : kept.reduce((n, x) => n + (x.particles || 0), 0);
  const all = noCounts ? null : j.decisions.reduce((n, x) => n + (x.particles || 0), 0);
  return [
    `2D classes of ${j.project} ${j.job}: ${kept.length} of ${j.decisions.length} kept (${fmtInt(kParticles)} of ${fmtInt(all)} particles). `
      + `Limits: a real particle with clear structure (vision model ${j.model}; one seen only faintly needs ${j.limits.faintResolutionA === null ? 'a known resolution' : `${j.limits.faintResolutionA} Å or better`}), resolution at most ${j.limits.resolutionA} Å (best particle class ${j.limits.bestResolutionA === null ? '?' : `${j.limits.bestResolutionA.toFixed(1)} Å`}), at least ${fmtInt(j.limits.minParticles)} particles.`,
    ...(noCounts ? [`No class particle counts came from cryoEM${j.problems && j.problems.length ? `: ${j.problems.join('; ')}` : ''}.`] : []),
    ...j.decisions.map(x => `- class ${x.number}: ${x.reason}`)
  ].join('\n');
}

// The text Select 2D carries in cryoEM ("why", at most 2000 characters): the kept classes first.
function whyText(j) {
  const lines = [...j.decisions.filter(x => x.kept), ...j.decisions.filter(x => !x.kept)].map(x => `${x.number}: ${x.reason}`);
  let out = `AI decision (${j.model}), limits ${j.limits.resolutionA} Å, ${j.limits.minParticles} particles.`;
  for (const l of lines) { if (out.length + l.length + 1 > 1990) { out += '\n…'; break; } out += `\n${l}`; }
  return out;
}

// --- runs and their events ---------------------------------------------------------------------------------

async function remember(pool, { runId, userId, chatId, project, workspace, datasetId, origin, diameter, plan }) {
  await pool.query('INSERT INTO ai_cryo_runs (run_id, user_id, chat_id, project, workspace, dataset_id, origin, state, diameter_a, plan) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) '
    + 'ON DUPLICATE KEY UPDATE chat_id = COALESCE(VALUES(chat_id), chat_id), diameter_a = COALESCE(VALUES(diameter_a), diameter_a), plan = COALESCE(VALUES(plan), plan)',
  [String(runId).slice(0, 64), userId, chatId || null, project || null, workspace || null, datasetId || null, origin || 'chat', 'running', diameter || null, plan ? JSON.stringify(plan) : null]);
}

async function runOf(pool, runId) {
  return rowsOf(await pool.query('SELECT * FROM ai_cryo_runs WHERE run_id = ?', [String(runId)]))[0] || null;
}

// Writes into the chat the run was started from (nothing when it has none, or the chat was deleted).
async function tell(coreApi, run, text) {
  if (!run || !run.chat_id || typeof coreApi.getUserWorkspacePathForUserId !== 'function') return false;
  try {
    const ws = await coreApi.getUserWorkspacePathForUserId(Number(run.user_id));
    if (!ws || !ws.active) return false;
    const root = await storage.rootForWorkspace(ws, readConfig(coreApi).storageSubdir);
    await storage.append(root, run.chat_id, [{ id: randomUUID(), role: 'assistant', content: text, notices: [], at: new Date().toISOString(), status: 'done', cryoRun: run.run_id }]);
    return true;
  } catch (err) {
    if (err.status !== 404) console.error(`[ai] cryoSPARC run ${run.run_id}: could not write to the chat (${err.code || err.message})`);
    return false;
  }
}

// cryoEM's event, stored once (unique per run, step and status); 2xx means stored.
async function receive(coreApi, user, body) {
  const b = body && typeof body === 'object' ? body : {};
  const step = b.step && typeof b.step === 'object' ? b.step : null;
  if (b.runId !== undefined && b.runId !== null) b.runId = String(b.runId);
  if (!b.runId || !step || !Number.isInteger(Number(step.n)) || !['completed', 'failed', 'killed', 'waiting'].includes(step.status)) {
    throw Object.assign(new Error('runId and step {n, kind, job, status: completed|failed|killed|waiting} are needed'), { status: 400 });
  }
  const pool = coreApi.pool;
  let run = await runOf(pool, b.runId);
  if (run && Number(run.user_id) !== Number(user.id)) throw Object.assign(new Error('this run belongs to another person'), { status: 403 });
  if (!run) { await remember(pool, { runId: b.runId, userId: user.id, project: b.project, workspace: b.workspace, datasetId: b.datasetId, origin: 'cryoem' }); run = await runOf(pool, b.runId); }
  const key = `${b.runId}:${Number(step.n)}:${Number(step.iteration) || 0}:${step.status}`;
  const res = await pool.query('INSERT IGNORE INTO ai_cryo_run_events (event_key, run_id, user_id, body, state) VALUES (?, ?, ?, ?, ?)', [key.slice(0, 128), String(b.runId), user.id, JSON.stringify(b).slice(0, 60000), 'pending']);
  const fresh = (Array.isArray(res) ? res[0] && res[0].affectedRows : res && res.affectedRows) === 1;
  if (fresh) setImmediate(() => work(coreApi).catch(err => console.error(`[ai] cryoSPARC run events: ${err.message}`)));
  return { stored: true, duplicate: !fresh };
}

const queue = (coreApi, userId, runId, body) => cryoCall(coreApi, userId, 'POST', `/external/cryosparc/runs/${encodeURIComponent(runId)}/jobs`, { body });
const stopRun = (coreApi, userId, runId) => cryoCall(coreApi, userId, 'POST', `/external/cryosparc/runs/${encodeURIComponent(runId)}/stop`, { body: {} }).catch(() => null);
const doneRun = (coreApi, userId, runId, note) => cryoCall(coreApi, userId, 'POST', `/external/cryosparc/runs/${encodeURIComponent(runId)}/done`, { body: { note: String(note || '').slice(0, 2000) } }).catch(() => null);

async function setRun(pool, runId, change) {
  const keys = Object.keys(change);
  await pool.query(`UPDATE ai_cryo_runs SET ${keys.map(k => `${k} = ?`).join(', ')}, updated_at = NOW() WHERE run_id = ?`, [...keys.map(k => change[k]), runId]);
}

// --- the iterative 2D (the user's design, 12/12/2026) -------------------------------------------------------
// Two 2D stages, each tuned by iteration: A removes junk, B improves the good particles (tighter mask, recentring).
// In a stage: run 2D (on a random subset first when there are many particles), judge the classes, then clear the same
// job with changed settings and run it again, while an iteration improves significantly. Then (stage A on a subset:
// the full set with the best settings) Select 2D, and stage B on the kept particles; after B, the final Select 2D.
const MAX_ITER = 5;                     // iterations per stage (cryoEM allows 8)
const NO_GAIN_STOP = 2;                 // stop after this many iterations in a row without a significant gain
const MAX_GPU_HOURS = 12;               // 2D GPU time per run (cryoEM allows 24)
const SUBSET_OVER = 200000;             // more particles than this: stage A is tuned on a random subset ...
const SUBSET_COUNT = 100000;            // ... of this many
const GAIN_SHARE = 0.03;                // significant: +3 points of the particles in good classes ...
const GAIN_RES_A = 0.3;                 // ... or the best good class better by 0.3 Å (and 5 %) ...
const GAIN_RES_SHARE = 0.05;
const GAIN_MEDIAN_A = 0.5;              // ... or (stage B) the median good class better by 0.5 Å
const LOSS_SHARE = 0.02;                // never a gain when the good share drops by more than this

const clampN = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
// How many 2D classes for how many particles (skill cryosparc-job-2d-classification, from the cryoSPARC guide and forum):
// under 50k about 1000 particles per class (20-50); 100k-1M 100-200; 2-3M about 200; 4-6M 300-400, never more than 400
// (time per iteration rises steeply above 400). Big sets (1M and more) also get 200 particles per class per batch and
// 40 online-EM iterations.
const CLASS_MAX = 400;
const BIG_SET = 1000000;
function classesFor(n) {
  const x = Number(n);
  if (!Number.isFinite(x) || x <= 0) return 50;
  let k;
  if (x < 50000) k = clampN(Math.round(x / 1000), 20, 50);
  else if (x < 100000) k = 50 + ((x - 50000) / 50000) * 50;
  else if (x < 1000000) k = 100 + ((x - 100000) / 900000) * 100;
  else if (x < 3000000) k = 200;
  else if (x < 4000000) k = 200 + ((x - 3000000) / 1000000) * 100;
  else k = 300 + ((x - 4000000) / 2000000) * 100;
  return clampN(Math.round(k), 20, CLASS_MAX);
}
// The most classes cryoEM's job-types answer allows for class2d (400 from cryoEM 0.1.172, 200 before).
function classMaxIn(d) {
  // types[type == "class2d"].params[name == "classes"].max (both arrays)
  const t = d && Array.isArray(d.types) ? d.types.find(x => x && x.type === 'class2d') : null;
  const c = t && Array.isArray(t.params) ? t.params.find(x => x && x.name === 'classes') : null;
  const max = c ? Number(c.max) : NaN;
  return Number.isFinite(max) && max >= 2 ? max : 200;
}
// The full particle set's 2D after tuning on a subset: the tuned settings, with the classes (at most cryoEM's cap) and, for a
// big set, the batch and iterations the full count calls for.
function fullSetParams(tuned, plan) {
  const big = bigSetParams(plan.fullParticles);
  return { ...tuned, classes: Math.min(plan.classMax || 200, Math.max(tuned.classes || 50, classesFor(plan.fullParticles))),
    ...(big.batchPerClass ? { batchPerClass: Math.max(tuned.batchPerClass || 100, big.batchPerClass), onlineEmIterations: Math.max(tuned.onlineEmIterations || 20, big.onlineEmIterations) } : {}) };
}
const bigSetParams = n => (Number(n) >= BIG_SET ? { batchPerClass: 200, onlineEmIterations: 40 } : {});
function initialParams(stage, nParticles, diameter) {
  // From the cryoSPARC guide and forum (skill cryosparc-job-2d-classification): stage A sorts junk with the classes the
  // particle count calls for (classesFor), cryoSPARC's defaults otherwise, and a loose mask; stage B, on the kept
  // particles, has fewer classes (30 to 100), a somewhat higher initial uncertainty, recentring on and a mask just above the particle.
  if (stage === 'A') {
    return { classes: classesFor(nParticles || 150000), ...bigSetParams(nParticles), ...(diameter ? { maskDiameterA: Math.round(diameter * 1.3) } : {}) };
  }
  return { classes: clampN(Math.round((nParticles || 60000) / 2000), 30, 100), uncertaintyFactor: 3, recentre: true, ...(diameter ? { maskDiameterA: Math.round(diameter * 1.15) } : {}) };
}

// What the classes show, for the measure and the next move.
function measure(j) {
  const total = j.decisions.reduce((n, x) => n + (x.particles || 0), 0) || null;
  const good = j.decisions.filter(x => x.kept);
  const goodN = good.reduce((n, x) => n + (x.particles || 0), 0);
  const res = good.map(x => x.resolutionA).filter(x => x !== null).sort((a, b) => a - b);
  const share = n => (total ? n / total : 0);
  const junkN = j.decisions.filter(x => x.verdict !== 'particle').reduce((n, x) => n + (x.particles || 0), 0);
  const faintN = j.decisions.filter(x => x.verdict === 'particle' && x.clarity < MIN_CLARITY).reduce((n, x) => n + (x.particles || 0), 0);
  const offN = j.decisions.filter(x => x.verdict === 'particle' && x.centred === false).reduce((n, x) => n + (x.particles || 0), 0);
  const particleN = j.decisions.filter(x => x.verdict === 'particle').reduce((n, x) => n + (x.particles || 0), 0) || 0;
  const small = j.decisions.filter(x => (x.particles || 0) < j.limits.minParticles).length;
  return {
    classes: j.decisions.length, particles: total, goodClasses: good.length, goodParticles: goodN,
    goodShare: Math.round(share(goodN) * 1000) / 1000,
    bestResolutionA: res.length ? res[0] : null, medianResolutionA: res.length ? res[Math.floor(res.length / 2)] : null,
    junkShare: Math.round(share(junkN) * 1000) / 1000,
    faintShare: particleN ? Math.round((faintN / particleN) * 1000) / 1000 : 0,
    offCentreShare: particleN ? Math.round((offN / particleN) * 1000) / 1000 : 0,
    smallClassShare: j.decisions.length ? Math.round((small / j.decisions.length) * 1000) / 1000 : 0
  };
}

// Is m significantly better than best? Returns the reason, or null.
function gainOf(stage, m, best) {
  if (!best) return 'first result';
  if (m.goodShare < best.goodShare - LOSS_SHARE) return null;
  const parts = [];
  if (m.goodShare - best.goodShare >= GAIN_SHARE) parts.push(`good share ${pct(best.goodShare)} -> ${pct(m.goodShare)}`);
  if (m.bestResolutionA !== null && best.bestResolutionA !== null && best.bestResolutionA - m.bestResolutionA >= Math.max(GAIN_RES_A, GAIN_RES_SHARE * best.bestResolutionA)) parts.push(`best class ${best.bestResolutionA.toFixed(1)} -> ${m.bestResolutionA.toFixed(1)} Å`);
  if (stage === 'B' && m.medianResolutionA !== null && best.medianResolutionA !== null && best.medianResolutionA - m.medianResolutionA >= GAIN_MEDIAN_A) parts.push(`median good class ${best.medianResolutionA.toFixed(1)} -> ${m.medianResolutionA.toFixed(1)} Å`);
  return parts.length ? parts.join(', ') : null;
}
const pct = x => `${Math.round(x * 1000) / 10} %`;
// m significantly worse than best (the reverse of a gain)
const worseThan = (m, best) => best.goodShare - m.goodShare >= GAIN_SHARE
  || (m.bestResolutionA !== null && best.bestResolutionA !== null && m.bestResolutionA - best.bestResolutionA >= Math.max(GAIN_RES_A, GAIN_RES_SHARE * best.bestResolutionA));

// The settings changes, in order; each is tried at most once in a stage, from the best settings so far, when its
// symptom is seen. Each returns {params, why} or null. Names are cryoEM's (it maps them to cryoSPARC's own).
const MOVES = {
  A: [
    { key: 'more_classes', when: (m, p) => m.junkShare > 0.25 && (p.classes || 50) < CLASS_MAX, make: p => ({ params: { classes: clampN(Math.round((p.classes || 50) * 1.5), 2, CLASS_MAX) }, why: 'many particles sit in junk classes: more classes give the junk classes of its own' }) },
    { key: 'lock_early', when: m => m.bestResolutionA !== null && m.medianResolutionA !== null && m.medianResolutionA - m.bestResolutionA > 3, make: () => ({ params: { uncertaintyFactor: 1, maxAlignResolutionA: 12 }, why: 'junk seems to hide in good classes (their resolution spreads widely): a low initial uncertainty lets classes settle early, and aligning only to 12 Å keeps high-contrast junk out of the good classes' }) },
    { key: 'slow_em', when: m => m.faintShare > 0.3 || m.goodShare < 0.3, make: () => ({ params: { forceMax: false, onlineEmIterations: 40, batchPerClass: 200 }, why: 'the particle classes are faint or few: without forced max over poses/shifts, with more online-EM iterations and a larger batch per class, weak particles align better (slower)' }) },
    { key: 'more_views', when: m => m.goodClasses < 6, make: () => ({ params: { uncertaintyFactor: 4 }, why: 'few distinct good classes: a higher initial uncertainty keeps particles from settling into too few views early' }) }
  ],
  B: [
    { key: 'recentre', when: m => m.offCentreShare > 0.15, make: () => ({ params: { recentre: true, recentreBinaryMask: true }, why: 'some particle classes are off-centre: recentring on a binary mask of each class (for rings and cages too)' }) },
    { key: 'slow_em', when: m => m.faintShare > 0.2, make: () => ({ params: { forceMax: false, onlineEmIterations: 40, batchPerClass: 200 }, why: 'some particle classes are faint: no forced max over poses/shifts, more online-EM iterations and a larger batch per class' }) },
    { key: 'fewer_classes', when: (m, p) => m.smallClassShare > 0.3 && (p.classes || 50) > 30, make: p => ({ params: { classes: clampN(Math.round((p.classes || 50) * 0.7), 20, CLASS_MAX) }, why: 'many classes hold few particles: fewer classes give each class more particles and a better average' }) },
    { key: 'more_views', when: m => m.goodClasses < 6, make: () => ({ params: { uncertaintyFactor: 6 }, why: 'few distinct views: a higher initial uncertainty spreads the particles over more views' }) },
    { key: 'full_iter', when: () => true, make: () => ({ params: { fullIterations: 3 }, why: 'last step: more final full iterations, on all particles, sharpen the good classes' }) }
  ]
};
function nextMove(stage, m, params, tried, cap = 200) {
  for (const mv of MOVES[stage]) {
    if (tried.includes(mv.key) || !mv.when(m, params)) continue;
    const out = mv.make(params);
    if (out.params.classes) out.params.classes = Math.min(cap, out.params.classes);
    const changes = Object.entries(out.params).filter(([k, v]) => params[k] !== v);
    if (!changes.length) continue;
    return { key: mv.key, params: { ...params, ...out.params }, change: Object.fromEntries(changes), why: out.why };
  }
  return null;
}
const paramsText = p => Object.entries(p || {}).map(([k, v]) => `${k} ${v}`).join(', ') || 'defaults';
const mText = m => `${pct(m.goodShare)} of ${fmtInt(m.particles)} particles in ${m.goodClasses} good classes of ${m.classes}, best ${m.bestResolutionA === null ? '?' : `${m.bestResolutionA.toFixed(1)} Å`}, median good ${m.medianResolutionA === null ? '?' : `${m.medianResolutionA.toFixed(1)} Å`}, junk ${pct(m.junkShare)}`;

const planOf = run => { try { return run.plan ? JSON.parse(run.plan) : {}; } catch (err) { return {}; } };
async function savePlan(pool, run, plan, extra = {}) {
  run.plan = JSON.stringify(plan);
  await setRun(pool, run.run_id, { plan: run.plan, ...extra });
}
async function logIteration(pool, run, x) {
  await pool.query('INSERT IGNORE INTO ai_cryo_iterations (run_id, stage, iteration, job, params, metrics, gain, decision, reason, gpu_seconds) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [run.run_id, x.stage, x.iteration, x.job, JSON.stringify(x.params || {}), JSON.stringify(x.metrics || {}), x.gain || null, x.decision, String(x.reason || '').slice(0, 2000), x.gpuSeconds || null]);
}
// cryoEM's 502 not_queued: the job was cleared but not queued; the event is tried again later (it may be iterated again).
const iterate = (coreApi, uid, runId, n, body) => cryoCall(coreApi, uid, 'POST', `/external/cryosparc/runs/${encodeURIComponent(runId)}/steps/${encodeURIComponent(n)}/iterate`, { body })
  .catch((err) => { if (err.status === 502 && err.code === 'not_queued') err.retry = true; throw err; });
const runInfo = (coreApi, uid, runId) => cryoCall(coreApi, uid, 'GET', `/external/cryosparc/runs/${encodeURIComponent(runId)}`).then(d => d.run || d).catch(() => null);

async function stopWith(coreApi, run, text, note) {
  await setRun(coreApi.pool, run.run_id, { state: 'stopped', note: String(note).slice(0, 250) });
  await stopRun(coreApi, Number(run.user_id), run.run_id);
  await tell(coreApi, run, text);
}

// A new 2D of a stage (iteration 1).
async function startStage(coreApi, run, plan, stage, particlesJob, nParticles, onSubset) {
  const params = initialParams(stage, nParticles, plan.diameter);
  if (params.classes) params.classes = Math.min(plan.classMax || 200, params.classes);
  plan.stage = stage;
  plan[stage] = { iteration: 0, best: null, bestParams: null, params, tried: [], noGain: 0, onSubset: !!onSubset, particlesJob, restoring: false };
  const reason = `Stage ${stage} (${stage === 'A' ? 'remove junk' : 'improve the good particles'}), iteration 1${onSubset ? `, on a random subset of ${fmtInt(SUBSET_COUNT)}` : ''}: ${paramsText(params)}.`;
  const d = await queue(coreApi, Number(run.user_id), run.run_id, { type: 'class2d', inputs: { particles: particlesJob }, params, stage, reason });
  await savePlan(coreApi.pool, run, plan);
  await tell(coreApi, run, `**2D stage ${stage} started:** ${d.job && d.job.uid ? d.job.uid : ''} on the particles of ${particlesJob}${onSubset ? ` (a random subset of ${fmtInt(SUBSET_COUNT)})` : ''}; settings: ${paramsText(params)}. I will look at the classes when it is done.`);
}

// From a particle job (an Extract, or a Select 2D for stage B): start stage A (with a subset when large) or B.
async function fromParticles(coreApi, run, plan, stage, job, n) {
  if (stage === 'A' && n && n > SUBSET_OVER) {
    plan.stage = 'A'; plan.fullParticlesJob = job; plan.fullParticles = n;
    const d = await queue(coreApi, Number(run.user_id), run.run_id, { type: 'subset', inputs: { particles: job }, params: { count: SUBSET_COUNT } });
    await savePlan(coreApi.pool, run, plan);
    await tell(coreApi, run, `**Random subset queued:** ${d.job && d.job.uid ? d.job.uid : ''}, ${fmtInt(SUBSET_COUNT)} of the ${fmtInt(n)} particles of ${job}, to tune the first 2D quickly.`);
    return 'subset queued';
  }
  await startStage(coreApi, run, plan, stage, job, n, false);
  return `stage ${stage} started`;
}
const countOf = async (coreApi, uid, project, job) => {
  const r = await cryoCall(coreApi, uid, 'GET', `/external/cryosparc/projects/${project}/jobs/${job}/results`).catch(() => null);
  const c = r && (r.results || r).counts;
  // Select 2D: particlesSelected; Extract: particlesExtracted; a subset: outputs.split_0 (cryoEM 0.1.167)
  const n = c && (c.particlesSelected ?? c.particlesExtracted ?? (c.outputs && c.outputs.split_0));
  return Number.isFinite(Number(n)) ? Number(n) : null;
};

// One event: what the AI does next. Returns a short note for the log.
async function handle(coreApi, run, ev) {
  const pool = coreApi.pool;
  const uid = Number(run.user_id);
  const s = ev.step;
  const project = ev.project || run.project;
  const workspace = ev.workspace || run.workspace;
  if (run.state !== 'running') return `run is ${run.state}: nothing done`;
  if (project && project !== run.project) { await setRun(pool, run.run_id, { project, workspace }); run.project = project; run.workspace = workspace; }
  const plan = planOf(run);
  if (run.diameter_a && !plan.diameter) plan.diameter = Number(run.diameter_a);
  if (!plan.classMax) plan.classMax = classMaxIn(await cryoCall(coreApi, uid, 'GET', '/external/cryosparc/job-types').catch(() => null));
  const label = `${s.kind}${s.job ? ` ${s.job}` : ''}`;
  if (s.status === 'waiting') return 'waiting: nothing to do';
  if (s.status === 'failed' || s.status === 'killed') {
    await stopWith(coreApi, run, `**cryoSPARC run stopped:** ${label} in ${project} ${workspace || ''} ${s.status}${s.error ? `: ${s.error}` : ''}. Nothing more was queued; look at the job in cryoSPARC, and ask me if you want help with it.`, `${label} ${s.status}`);
    return 'stopped on failure';
  }
  if (Number.isFinite(Number(s.gpuSeconds))) plan.gpuSeconds = (plan.gpuSeconds || 0) + Number(s.gpuSeconds);

  if (s.kind === 'export') {
    const ex = (Array.isArray(s.jobs) ? s.jobs : []).filter(x => x && /extract/i.test(String(x.key || '')) && x.status === 'completed' && x.uid).pop();
    if (!ex) {
      await setRun(pool, run.run_id, { state: 'done', note: 'export completed, no particles' });
      await doneRun(coreApi, uid, run.run_id, 'export completed');
      await tell(coreApi, run, `**cryoSPARC export finished** (${project} ${workspace || ''}). It made no particles (picking was not on), so there is nothing for 2D yet. Ask me to plan picking and extraction.`);
      return 'export done, no particles';
    }
    await tell(coreApi, run, `**cryoSPARC export finished** (${project} ${workspace || ''}); its particles are in ${ex.uid}.`);
    return fromParticles(coreApi, run, plan, 'A', ex.uid, await countOf(coreApi, uid, project, ex.uid));
  }
  if (s.kind === 'subset') {
    await startStage(coreApi, run, plan, 'A', s.job, (await countOf(coreApi, Number(run.user_id), ev.project || run.project, s.job)) || SUBSET_COUNT, true);
    return 'stage A started on the subset';
  }
  if (s.kind === 'select2d') {
    if (plan.stage === 'A') return fromParticles(coreApi, run, plan, 'B', s.job, await countOf(coreApi, uid, project, s.job));
    await setRun(pool, run.run_id, { state: 'done', note: `final selection ${s.job}` });
    await doneRun(coreApi, uid, run.run_id, `final selection ${s.job}`);
    const n = await countOf(coreApi, uid, project, s.job);
    await tell(coreApi, run, `**cryoSPARC run finished:** the final particle set is Select 2D ${s.job} in ${project} ${workspace || ''}${n !== null ? ` (${fmtInt(n)} particles)` : ''}. Next would be ab initio; ask me if you want it.`);
    return 'done';
  }
  if (s.kind !== 'class2d') return `nothing to do for ${s.kind}`;

  // A 2D ended: a run that began with the person's own 2D job starts stage A on it.
  const stage = s.stage === 'B' || s.stage === 'A' ? s.stage : (plan.stage || 'A');
  if (!plan[stage]) { plan.stage = stage; plan[stage] = { iteration: 0, best: null, bestParams: null, params: s.params || {}, tried: [], noGain: 0, onSubset: false, particlesJob: null, restoring: false }; }
  const st = plan[stage];
  // a wake-up for a stage that has ended, or for an iteration already handled, changes nothing
  const itNo = Number.isFinite(Number(s.iteration)) ? Number(s.iteration) : null;
  if (st.job === s.job && st.closed) return `stage ${stage} of ${s.job} has ended: nothing done`;
  if (st.job === s.job && itNo !== null && st.lastIteration && itNo <= st.lastIteration) return `iteration ${itNo} of ${s.job} was handled: nothing done`;
  st.iteration += 1;
  st.job = s.job; st.n = s.n; st.lastIteration = itNo;
  // stage A removes junk only: a faint particle class may be a rare view and is kept (the guide's advice for curation)
  const j = await judge(coreApi, uid, project, s.job, { lenient: stage === 'A' });
  await saveDecisions(pool, uid, run.run_id, j);
  const m = measure(j);
  const gain = gainOf(stage, m, st.best);
  const ranWith = s.params && typeof s.params === 'object' ? s.params : st.params;
  if (gain) { st.best = m; st.bestParams = ranWith; st.bestKeep = j.decisions.filter(x => x.kept).map(x => x.number); st.bestWhy = whyText(j); st.noGain = 0; } else st.noGain += 1;

  // Stop the stage? (restoring: this was the rerun with the best settings)
  const info = await runInfo(coreApi, uid, run.run_id);
  if (info && info.status && info.status !== 'running') {
    await setRun(pool, run.run_id, { state: info.status === 'done' ? 'done' : 'stopped', note: `run ${info.status} in cryoEM` });
    return `run ${info.status} in cryoEM: nothing queued`;
  }
  const usedH = info && info.limits && Number.isFinite(Number(info.limits.gpuHoursUsed)) ? Number(info.limits.gpuHoursUsed) : (plan.gpuSeconds || 0) / 3600;
  const maxH = Math.min(MAX_GPU_HOURS, info && info.limits && Number(info.limits.maxGpuHours) > 0 ? Number(info.limits.maxGpuHours) : MAX_GPU_HOURS);
  const move = st.restoring ? null : nextMove(stage, st.best || m, st.bestParams || ranWith, st.tried, plan.classMax || 200);
  let stopWhy = null;
  if (st.restoring) stopWhy = 'the best settings are back';
  else if (st.noGain >= NO_GAIN_STOP) stopWhy = `${NO_GAIN_STOP} iterations in a row without a significant gain`;
  else if (st.iteration >= MAX_ITER) stopWhy = `the limit of ${MAX_ITER} iterations`;
  else if (usedH >= maxH) stopWhy = `the GPU time limit (${maxH} h; ${usedH.toFixed(1)} h used)`;
  else if (!move) stopWhy = 'no setting left to try';
  const head = `**2D stage ${stage}, iteration ${st.iteration} (${s.job}):** ${mText(m)}. ${gain ? `Better: ${gain}.` : 'No significant gain.'}`;
  await logIteration(pool, run, { stage, iteration: st.iteration, job: s.job, params: ranWith, metrics: m, gain, decision: stopWhy ? 'stop' : 'iterate', reason: stopWhy || (move && move.why), gpuSeconds: s.gpuSeconds });

  if (!stopWhy) {
    st.tried.push(move.key);
    st.params = move.params;
    const reason = `Stage ${stage}, iteration ${st.iteration + 1}: ${mText(m)}. Change: ${paramsText(move.change)}, because ${move.why}.`;
    await iterate(coreApi, uid, run.run_id, s.n, { params: move.change, reason: reason.slice(0, 2000), stage });
    await savePlan(pool, run, plan);
    await tell(coreApi, run, `${head}\nNext: the same job again with ${paramsText(move.change)}, because ${move.why}.`);
    return `iterate ${stage}${st.iteration + 1}`;
  }
  // The stage ends. The job holds the last iteration: when that is significantly worse than the best, it runs once
  // more with the best settings (a last result within the noise of the best is kept as it is).
  if (!st.restoring && st.best && st.best !== m && st.bestParams && worseThan(m, st.best)) {
    const back = Object.fromEntries(Object.keys({ ...ranWith, ...st.bestParams }).map(k => [k, st.bestParams[k] === undefined ? null : st.bestParams[k]]));
    st.restoring = true; st.params = st.bestParams;
    await iterate(coreApi, uid, run.run_id, s.n, { params: back, reason: `Stage ${stage} ends (${stopWhy}); the job runs once more with the best settings found: ${paramsText(st.bestParams)}.`, stage });
    await savePlan(pool, run, plan);
    await tell(coreApi, run, `${head}\nStage ${stage} ends (${stopWhy}). The best result was an earlier iteration, so the job runs once more with those settings: ${paramsText(st.bestParams)}.`);
    return `restore best ${stage}`;
  }
  // Stage A tuned on a subset: the full particle set with the best settings, as a new job of stage A.
  if (stage === 'A' && st.onSubset && plan.fullParticlesJob) {
    // The settings tuned on the subset, with the classes (and batch and iterations) the full particle count calls for:
    // 100 classes found best on 100k particles would be far too few on 4M.
    const params = fullSetParams(st.bestParams || ranWith, plan);
    plan.A = { iteration: 0, best: null, bestParams: null, params, tried: MOVES.A.map(x => x.key), noGain: 0, onSubset: false, particlesJob: plan.fullParticlesJob, restoring: true, tuned: true };
    const d = await queue(coreApi, uid, run.run_id, { type: 'class2d', inputs: { particles: plan.fullParticlesJob }, params, stage: 'A', reason: `Stage A tuned on a subset (${stopWhy}); now all ${fmtInt(plan.fullParticles)} particles with the best settings: ${paramsText(params)}.` });
    await savePlan(pool, run, plan);
    await tell(coreApi, run, `${head}\nStage A tuning ends (${stopWhy}). ${d.job && d.job.uid ? d.job.uid : 'A 2D job'} now runs on all ${fmtInt(plan.fullParticles)} particles of ${plan.fullParticlesJob} with the best settings: ${paramsText(params)}.`);
    return 'stage A on the full set';
  }
  const keep = j.decisions.filter(x => x.kept).map(x => x.number);
  st.closed = true;
  if (!keep.length) {
    await stopWith(coreApi, run, `${head}\n**cryoSPARC run stopped:** I kept none of the 2D classes of ${s.job}, so nothing more was queued.\n\n${decisionsText(j)}`, `no class kept in ${s.job}`);
    return 'stopped: no class kept';
  }
  const d = await queue(coreApi, uid, run.run_id, { type: 'select2d', inputs: { classes: s.job }, params: { keep }, why: whyText(j) });
  await savePlan(pool, run, plan);
  await tell(coreApi, run, `${head}\nStage ${stage} ends (${stopWhy}). Select 2D ${d.job && d.job.uid ? d.job.uid : ''} is queued with classes ${keep.join(', ')}${stage === 'A' ? '; stage B follows on the kept particles' : '; it is the final selection'}.\n\n${decisionsText(j)}`);
  return `select2d ${stage}`;
}

let working = false;
async function work(coreApi) {
  if (working) return;
  working = true;
  try {
    const pool = coreApi.pool;
    for (;;) {
      const ev = rowsOf(await pool.query("SELECT * FROM ai_cryo_run_events WHERE state = 'pending' AND (next_at IS NULL OR next_at <= NOW()) ORDER BY id LIMIT 1"))[0];
      if (!ev) break;
      const body = JSON.parse(ev.body);
      const run = await runOf(pool, ev.run_id);
      let note;
      try {
        note = await handle(coreApi, run, body);
        await pool.query("UPDATE ai_cryo_run_events SET state = 'done', note = ?, handled_at = NOW() WHERE id = ?", [String(note).slice(0, 500), ev.id]);
      } catch (err) {
        const tries = Number(ev.tries || 0) + 1;
        if (err.retry && tries < MAX_TRIES) {
          await pool.query('UPDATE ai_cryo_run_events SET tries = ?, note = ?, next_at = ? WHERE id = ?', [tries, err.message.slice(0, 500), new Date(Date.now() + RETRY_MS), ev.id]);
        } else {
          await pool.query("UPDATE ai_cryo_run_events SET state = 'failed', tries = ?, note = ?, handled_at = NOW() WHERE id = ?", [tries, err.message.slice(0, 500), ev.id]);
          if (run && run.state === 'running') {
            await setRun(pool, run.run_id, { state: 'stopped', note: err.message.slice(0, 250) });
            await stopRun(coreApi, Number(run.user_id), run.run_id);
            await tell(coreApi, run, `**cryoSPARC run stopped:** after ${body.step.kind} ${body.step.job || ''} I could not go on: ${err.message}. Nothing more was queued.`);
          }
        }
      }
    }
  } finally { working = false; }
}

// Events waiting for a retry (and any left by a restart): every minute.
function schedule(coreApi) {
  setInterval(() => work(coreApi).catch(err => console.error(`[ai] cryoSPARC run events: ${err.code || err.message}`)), 60000).unref();
  setTimeout(() => work(coreApi).catch(() => {}), 20000).unref();
}

module.exports = { fullSetParams, classMaxIn, classesFor, bigSetParams, CLASS_MAX, BIG_SET, SUBSET_OVER, SUBSET_COUNT, judge, decide, decisionsText, whyText, saveDecisions, remember, receive, handle, work, schedule, runOf, measure, gainOf, nextMove, initialParams, MOVES, MAX_ITER, JUDGE_RULES };
