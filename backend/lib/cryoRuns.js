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

const ROUNDS = 2;                       // 2D rounds in a run: the first 2D, then one 2D on the kept set
const DEFAULT_CLASSES = 50;             // the first 2D after an export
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
  + 'verdict and clarity. Do not guess from the class number. note: at most 12 words on what you see.';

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
            note: { type: 'string', maxLength: 120 }
          },
          required: ['number', 'verdict', 'clarity', 'note']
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
    got.set(n, { verdict: VERDICTS.includes(x.verdict) ? x.verdict : 'unclear', clarity: Math.max(0, Math.min(3, Number(x.clarity) || 0)), note: String(x.note || '').slice(0, 120) });
  }
  return got;
}

// The decision rule (the user's): keep a class that shows a real particle (clear structure; not ice, carbon edge,
// aggregate or noise) with a reasonable resolution and particle count. Pure: classes [{number, particles,
// resolutionA, vision: {verdict, clarity, note}}] -> [{number, kept, reason, ...}] and the limits used.
function decide(classes) {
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
    else if (v.clarity < MIN_CLARITY && (r === null || faintLimit === null || r > faintLimit)) why = `structure faint (clarity ${v.clarity} of 3) and the numbers not strong enough to keep it (resolution ${r === null ? '?' : `${r.toFixed(1)} Å`}, needs ${faintLimit === null ? 'a known resolution' : `${limits.faintResolutionA} Å or better`})`;
    else if (p !== null && p < minParticles) why = `too few particles (${fmtInt(p)}, at least ${fmtInt(minParticles)})`;
    else if (r !== null && r > resLimit) why = `resolution ${r.toFixed(1)} Å worse than the limit ${limits.resolutionA} Å`;
    const kept = !why;
    const how = v.clarity < MIN_CLARITY ? 'a particle seen faintly, kept on its strong numbers' : 'real particle';
    return { number: c.number, particles: p, resolutionA: r, verdict: v.verdict, clarity: v.clarity, note: v.note, kept, reason: kept ? `kept: ${how}, ${nums}; ${seen}` : `dropped: ${why}; ${nums}; ${seen}` };
  });
  return { decisions: out, limits };
}

// Reads a completed 2D Classification's classes (with their images) as the person, shows each image to the vision
// model, and decides. Throws (with err.code) when the classes or the vision model cannot be had.
async function judge(coreApi, userId, project, job) {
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
  const { decisions, limits } = decide(classes.map(c => ({ ...c, vision: seen.get(c.number) || (c.png ? { verdict: 'unclear', clarity: 0, note: 'the vision model gave no answer' } : { verdict: 'unclear', clarity: 0, note: 'no image' }) })));
  return { project: d.project || project, job: d.uid || job, workspace: d.workspace || null, decisions, limits, model: o.keyword };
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
  const kParticles = kept.reduce((n, x) => n + (x.particles || 0), 0);
  const all = j.decisions.reduce((n, x) => n + (x.particles || 0), 0);
  return [
    `2D classes of ${j.project} ${j.job}: ${kept.length} of ${j.decisions.length} kept (${fmtInt(kParticles)} of ${fmtInt(all)} particles). `
      + `Limits: a real particle with clear structure (vision model ${j.model}; one seen only faintly needs ${j.limits.faintResolutionA === null ? 'a known resolution' : `${j.limits.faintResolutionA} Å or better`}), resolution at most ${j.limits.resolutionA} Å (best particle class ${j.limits.bestResolutionA === null ? '?' : `${j.limits.bestResolutionA.toFixed(1)} Å`}), at least ${fmtInt(j.limits.minParticles)} particles.`,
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

async function remember(pool, { runId, userId, chatId, project, workspace, datasetId, origin }) {
  await pool.query('INSERT INTO ai_cryo_runs (run_id, user_id, chat_id, project, workspace, dataset_id, origin, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?) '
    + 'ON DUPLICATE KEY UPDATE chat_id = COALESCE(VALUES(chat_id), chat_id)',
  [String(runId).slice(0, 64), userId, chatId || null, project || null, workspace || null, datasetId || null, origin || 'chat', 'running']);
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
  const key = `${b.runId}:${Number(step.n)}:${step.status}`;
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

// One event: what the AI does next. Returns a short note for the log.
async function handle(coreApi, run, ev) {
  const pool = coreApi.pool;
  const uid = Number(run.user_id);
  const s = ev.step;
  const project = ev.project || run.project;
  const workspace = ev.workspace || run.workspace;
  if (run.state !== 'running') return `run is ${run.state}: nothing done`;
  if (project && project !== run.project) await setRun(pool, run.run_id, { project, workspace });
  const label = `${s.kind}${s.job ? ` ${s.job}` : ''}`;
  if (s.status === 'waiting') return 'waiting: nothing to do';
  if (s.status === 'failed' || s.status === 'killed') {
    await setRun(pool, run.run_id, { state: 'stopped', note: `${label} ${s.status}` });
    await stopRun(coreApi, uid, run.run_id);
    await tell(coreApi, run, `**cryoSPARC run stopped:** ${label} in ${project} ${workspace || ''} ${s.status}${s.error ? `: ${s.error}` : ''}. Nothing more was queued; look at the job in cryoSPARC, and ask me if you want help with it.`);
    return 'stopped on failure';
  }
  // completed
  if (s.kind === 'export') {
    // The export's chain ended. With an Extract job in it (cryoEM's export can pick and extract), the first 2D
    // Classification goes on its particles; otherwise the run ends here and the person is told the next steps.
    const ex = (Array.isArray(s.jobs) ? s.jobs : []).filter(x => x && /extract/i.test(String(x.key || '')) && x.status === 'completed' && x.uid).pop();
    if (ex) {
      const params = { classes: Number(run.classes_count) || DEFAULT_CLASSES };
      const d = await queue(coreApi, uid, run.run_id, { type: 'class2d', inputs: { particles: ex.uid }, params });
      await tell(coreApi, run, `**cryoSPARC export finished** (${project} ${workspace || ''}). 2D Classification ${d.job && d.job.uid ? d.job.uid : ''} is queued on the particles of ${ex.uid}, ${params.classes} classes. I will judge its classes when it is done.`);
      return 'class2d queued after the export';
    }
    await setRun(pool, run.run_id, { state: 'done', note: 'export completed' });
    await doneRun(coreApi, uid, run.run_id, 'export completed');
    await tell(coreApi, run, `**cryoSPARC export finished** (${project} ${workspace || ''}). The micrographs are ready; the next steps are particle picking and extraction, then 2D classes. Ask me to plan them.`);
    return 'export done';
  }
  if (s.kind === 'class2d') {
    const round = Number(run.round || 0) + 1;
    const j = await judge(coreApi, uid, project, s.job);
    await saveDecisions(pool, uid, run.run_id, j);
    const keep = j.decisions.filter(x => x.kept).map(x => x.number);
    if (!keep.length) {
      await setRun(pool, run.run_id, { state: 'stopped', round, note: `no class kept in ${s.job}` });
      await stopRun(coreApi, uid, run.run_id);
      await tell(coreApi, run, `**cryoSPARC run stopped:** I kept none of the 2D classes of ${s.job}, so nothing more was queued.\n\n${decisionsText(j)}`);
      return 'stopped: no class kept';
    }
    const d = await queue(coreApi, uid, run.run_id, { type: 'select2d', inputs: { classes: s.job }, params: { keep }, why: whyText(j) });
    await setRun(pool, run.run_id, { round, classes_count: j.decisions.length });
    await tell(coreApi, run, `**2D classes of ${s.job} judged (round ${round} of ${ROUNDS}):** Select 2D ${d.job && d.job.uid ? d.job.uid : ''} is queued with classes ${keep.join(', ')}.\n\n${decisionsText(j)}`);
    return `select2d queued (${keep.length} classes)`;
  }
  if (s.kind === 'select2d') {
    if (Number(run.round || 0) >= ROUNDS) {
      await setRun(pool, run.run_id, { state: 'done', note: `final selection ${s.job}` });
      await doneRun(coreApi, uid, run.run_id, `final selection ${s.job}`);
      const sel = await cryoCall(coreApi, uid, 'GET', `/external/cryosparc/projects/${project}/jobs/${s.job}/results`).catch(() => null);
      const n = sel && (sel.results || sel).counts ? ((sel.results || sel).counts.particlesSelected ?? (sel.results || sel).counts.particles) : null;
      await tell(coreApi, run, `**cryoSPARC run finished:** the final particle set is Select 2D ${s.job} in ${project} ${workspace || ''}${n !== null && n !== undefined ? ` (${fmtInt(Number(n))} particles)` : ''}. Next would be ab initio; ask me if you want it.`);
      return 'done';
    }
    const params = run.classes_count ? { classes: Number(run.classes_count) } : {};
    const d = await queue(coreApi, uid, run.run_id, { type: 'class2d', inputs: { particles: s.job }, params });
    await tell(coreApi, run, `**Second 2D Classification queued:** ${d.job && d.job.uid ? d.job.uid : ''} on the particles kept in ${s.job}${params.classes ? `, ${params.classes} classes` : ''}. I will judge its classes when it is done.`);
    return 'class2d queued';
  }
  return `nothing to do for ${s.kind}`;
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

module.exports = { judge, decide, decisionsText, whyText, saveDecisions, remember, receive, handle, work, schedule, runOf, ROUNDS, JUDGE_RULES };
