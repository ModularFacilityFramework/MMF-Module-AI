// cryoSPARC through module `cryoem`: the person's cryoSPARC projects,
// workspaces and jobs, their raw data datasets, and the standard export
// (Import Movies, Patch Motion Correction, Patch CTF, Curate Exposures with a
// CTF-fit cut-off, Micrograph Denoiser) made by cryoem's own export, the same
// one its Export button makes. Every call goes through core as the asking person
// (callModuleAsUser): cryoem applies that person's own rights.
//
// Queueing is at the person's word (the user's rule, 13/12/2026: no confirmation click):
// 1. cryosparc_export_plan / cryosparc_job_plan ask cryoem to check the export or job and keep it as a plan;
// 2. when one of the person's last 3 messages in this chat (less than 15 minutes old) asks for it, the same call
//    records that instruction (lib/clicks.js, kind "instruction") and starts the plan; cryoem reads the record
//    itself (GET /ai/external/clicks/:token) before it queues anything. The start tools start a plan left unqueued.
const CONFIRM = 'Yes, queue it';
const PLAN_MS = 15 * 60 * 1000;
const UID_RE = /^P\d{1,6}$/i;
// cryoSPARC's web pages: the site's address comes from MODULE_AI_CRYOSPARC_URL (no address, no links).
// Every page address ends in "*".
const page = (ctx, path) => (ctx && ctx.cfg && ctx.cfg.cryosparcUrl ? `${ctx.cfg.cryosparcUrl}${path}` : '');
const WUID_RE = /^W\d{1,6}$/i;
const JUID_RE = /^J\d{1,7}$/i;
const clicks = require('./clicks');
const provenance = require('./provenance');
const { formatDate, formatDateTime } = require('./dates');
const plans = new Map(); // planId -> { kind: 'export'|'job', userId, chatId, at, summary, used }

// Which cryoSPARC projects this person may see (the user's rule): CryoEM's classification list, which
// CryoEM filters for the person (projects shared with them in cryoSPARC; administrators and developers
// see all). CryoEM's other cryoSPARC routes check only the page right, so every call below goes
// through this list: a project not in it is "not found", and lists are cut down to it. Kept 30 s.
const SHARED_MS = 30000;
const shared = new Map(); // userId -> { at, set: Promise<Set<uid>> }
function sharedProjects(ctx) {
  const key = String(ctx.userId);
  const hit = shared.get(key);
  if (hit && Date.now() - hit.at < SHARED_MS) return hit.set;
  const set = rawCall(ctx, 'GET', '/external/cryosparc/classification')
    .then(d => new Set((d.projects || []).map(x => String(x.uid).toUpperCase())))
    .catch((err) => {
      shared.delete(key);
      throw new Error(`could not check which cryoSPARC projects are shared with this person (${err.message}); a CryoEM module with the classification list (0.1.135 or later) is needed`);
    });
  shared.set(key, { at: Date.now(), set });
  return set;
}
const notShared = uid => Object.assign(new Error(`${uid}: not found, or not shared with this person in cryoSPARC.`), { status: 404 });
const PROJECT_PATH = /^\/external\/cryosparc\/projects\/([^/?]+)/;
async function call(ctx, method, path, opts = {}) {
  if (path === '/external/cryosparc/classification') return rawCall(ctx, method, path, opts);
  const m = PROJECT_PATH.exec(path);
  const mine = m || path === '/external/cryosparc/projects' || path === '/external/cryosparc/my-jobs' || /^\/external\/rawdata\/datasets\/[^/]+\/export-options$/.test(path)
    ? await sharedProjects(ctx) : null;
  if (m && !mine.has(decodeURIComponent(m[1]).toUpperCase())) throw notShared(decodeURIComponent(m[1]).toUpperCase());
  const d = await rawCall(ctx, method, path, opts);
  if (!mine || !d || typeof d !== 'object') return d;
  const keep = x => x && mine.has(String(x.uid || x.project || x.projectUid || '').toUpperCase());
  if (path === '/external/cryosparc/projects' && Array.isArray(d.projects)) return { ...d, projects: d.projects.filter(keep) };
  if (path === '/external/cryosparc/my-jobs' && Array.isArray(d.jobs)) {
    const jobs = d.jobs.filter(j => mine.has(String(j.project || j.projectUid || '').toUpperCase()));
    return { ...d, jobs, total: jobs.length };
  }
  if (d.lists && Array.isArray(d.lists.projects)) return { ...d, lists: { ...d.lists, projects: d.lists.projects.filter(keep) } };
  return d;
}

async function rawCall(ctx, method, path, opts = {}) {
  if (!ctx.coreApi || typeof ctx.coreApi.callModuleAsUser !== 'function') throw new Error('the CryoEM module cannot be reached from the AI module here');
  const r = await ctx.coreApi.callModuleAsUser(ctx.userId, 'cryoem', method, path, { timeoutMs: 60000, ...opts });
  if (r.ok) return r.data;
  if (r.refused) throw new Error(`MFF did not let the AI reach the CryoEM module (${r.reason})`);
  if (r.status === 404 && (!r.data || !r.data.error)) throw new Error('the CryoEM module does not have this yet (a newer CryoEM module is needed)');
  const why = (r.data && (r.data.error || r.data.message)) || r.error || `the CryoEM module answered ${r.status}`;
  const problems = r.data && Array.isArray(r.data.problems) && r.data.problems.length ? ` Problems: ${r.data.problems.join('; ')}` : '';
  const err = new Error(`${why}${problems}`);
  err.status = r.status;
  err.code = r.data && r.data.code;
  err.data = r.data;
  throw err;
}

const line = (...parts) => parts.filter(x => x !== undefined && x !== null && x !== '' && x !== false).join(' · ');
const placeOf = p => (typeof p === 'string' ? p : p && (p.path || p.folder || p.dir)) || null;
const placeText = p => (typeof p === 'string' ? p : line(placeOf(p), p && (p.groupName || p.group) && `group ${p.groupName || p.group}`));
const list = (rows, fmt, max = 60) => (rows.length ? rows.slice(0, max).map(fmt).join('\n') + (rows.length > max ? `\n… and ${rows.length - max} more` : '') : '(none)');

const VALUE_LABEL = { psize_A: 'pixel size (Å)', accel_kv: 'voltage (kV)', cs_mm: 'Cs (mm)', total_dose_e_per_A2: 'total dose (e/Å²)', compute_num_gpus: 'GPUs', amp_contrast: 'amplitude contrast', auto_threshold_ctf_fit_to_A: 'CTF fit cut-off (Å, kept range)' };
// "auto_threshold_ctf_fit_to_A": "0,7" is cryoSPARC's kept range: the cut-off is its upper end.
const valueText = (k, v) => (k === 'auto_threshold_ctf_fit_to_A' ? `CTF fit cut-off ${String(v).split(',').pop()} Å (worse micrographs are left out; finishes by itself)` : `${VALUE_LABEL[k] || k} ${v}`);
function summaryText(s) {
  if (!s || typeof s !== 'object') return JSON.stringify(s || {}).slice(0, 3000);
  if (s.dataset && s.movies && Array.isArray(s.jobs)) { // cryoem 0.1.85's plan summary
    const p = s.project || {};
    return [
      `- Dataset: ${s.dataset.name || s.dataset.id}${s.dataset.path ? ` (${s.dataset.path})` : ''}`,
      `- Movies: ${line(s.movies.pattern, s.movies.files !== undefined && `${s.movies.files} files`)}`,
      `- Gain: ${s.gain || 'none (already gain-corrected)'}${s.defectFile ? `; defect file ${s.defectFile}` : ''}`,
      `- Project: ${p.mode === 'existing' ? `${p.uid} ${p.title || ''} (existing), new workspace` : `NEW project "${p.title || ''}"`}${s.folder ? ` in ${s.folder}` : ''}`,
      `- Workspace: ${s.workspace || '-'}`,
      `- Jobs, in order${s.lane ? ` (lane ${s.lane})` : ''}${s.queue === false ? ', NOT queued' : ', all queued at once'}:`,
      ...s.jobs.map((j, i) => `  ${i + 1}. ${j.label || j.key}${j.values && Object.keys(j.values).length ? `: ${Object.entries(j.values).map(([k, v]) => valueText(k, v)).join(', ')}` : ''}${j.personCurates ? ' — WAITS FOR A PERSON (no cut-off)' : ''}`),
      ...(Array.isArray(s.sharing) && s.sharing.length ? [`- Shared with: ${s.sharing.map(x => `${x.name || x.login} (${x.level})`).join(', ')}`] : [])
    ].join('\n');
  }
  const out = [];
  for (const [k, v] of Object.entries(s)) {
    if (v === null || v === undefined || v === '') continue;
    if (Array.isArray(v)) out.push(`- ${k}: ${v.map(x => (typeof x === 'object' ? Object.values(x).filter(y => y !== null && y !== '').join(' ') : x)).join('; ')}`);
    else if (typeof v === 'object') out.push(`- ${k}: ${Object.entries(v).filter(([, y]) => y !== null && y !== '').map(([a, b]) => `${a} ${typeof b === 'object' ? JSON.stringify(b) : b}`).join(', ')}`);
    else out.push(`- ${k}: ${v}`);
  }
  return out.join('\n');
}

// The message asks for a job to be made, or says yes to one offered.
function asksForJob(m) {
  const t = String((m && m.text) || '').trim();
  return /\b(?:plan|prepare|queue|launch|submit|go ahead|do it|yes|set (?:it |this |that |one )?up)\b/i.test(t)
    || /^(?:please\s+|now\s+|ok,?\s+|okay,?\s+)?(?:run|start|pick|extract|classify|make|create|do|refine|select|export|process|import|reconstruct|re-?run|launch)\b/i.test(t)
    || /\b(?:can|could|would|will) you (?:please )?(?:run|start|pick|extract|classify|make|create|refine|select|export|process|import|reconstruct|launch)\b/i.test(t)
    || /\b(?:i want|i'd like|i would like|please)\b[^.?!]{0,30}\b(?:run|start|export|process|refine|classify|queued?|launch)\b/i.test(t)
    // "can you work on the 2D class jobs to get the best particle stack?", "carry on with the 2D", "go on"
    || /\b(?:can|could|would|will) you (?:please )?(?:work on|do|try|get|handle|take care of|go on|carry on|continue|set (?:it |this |that |one )?up)\b/i.test(t)
    || /^(?:please\s+)?(?:work on|try|get|carry on|go on|continue|proceed)\b/i.test(t)
    // any request to work on, run, do or try something (master for the user, 13/12/2026): "can you now go and work on
    // the 2D", "let's try a 2D with 100 classes", "I need you to improve the particle stack", "please get the best particles"
    || /\b(?:can|could|would|will) you\b[^.?!]{0,25}\b(?:work on|run|do|try|get|make|improve|clean|sort out|optimi[sz]e|tune|redo|fix|classify|refine|process|extract|pick|export|queue|start)\b/i.test(t)
    || /\b(?:let'?s|let us|go and|i need you to|i want you to|i'd like you to|i would like you to|please)\b[^.?!]{0,40}\b(?:work on|run|do|try|get|make|improve|clean|sort out|optimi[sz]e|tune|redo|classify|refine|process|extract|pick|export|queue|start)\b/i.test(t);
}

// The person's own instruction to run a job or export in this chat: the newest of their last 3 messages, sent less
// than 15 minutes ago, that asks for one (or says yes to one, or is the old "Yes, queue it" click). It is what the
// CryoEM module checks before it queues anything (the record of lib/clicks.js, kind "instruction"); null when the
// person asked for nothing of the kind.
// An instruction queues each kind of job once: a second "Yes, queue it" (an old button) or the same request again
// in the next answer never queues a duplicate. Kept in memory, like the plans.
const usedInstructions = new Map(); // `${userId}|${chatId}|${at}|${kind}` -> when
function instructionOf(ctx, kind) {
  for (const [k, when] of usedInstructions) if (Date.now() - when > PLAN_MS * 2) usedInstructions.delete(k);
  const mine = (ctx.history || []).filter(m => m.role === 'user').slice(-3).reverse();
  for (const m of mine) {
    const at = m.at ? Date.parse(m.at) : NaN;
    if (Number.isFinite(at) && Date.now() - at > PLAN_MS) continue;
    const t = String(m.text || '').trim();
    if (t === CONFIRM || asksForJob(m)) {
      const when = Number.isFinite(at) ? at : Date.now();
      if (kind && usedInstructions.has(`${ctx.userId}|${ctx.chatId}|${when}|${kind}`)) return null;
      return { text: t.replace(/\s+/g, ' ').slice(0, 64), at: when, key: `${ctx.userId}|${ctx.chatId}|${when}|${kind || ''}` };
    }
  }
  return null;
}
async function startJobPlan(ctx, id, p, instr) {
  const pool = ctx.coreApi && ctx.coreApi.pool;
  if (!pool) throw new Error('the person\'s instruction cannot be recorded here, so the CryoEM module could not check it');
  p.used = true;
  let d;
  try {
    const clickToken = await clicks.record(pool, { userId: ctx.userId, planId: id, chatId: ctx.chatId, answerId: ctx.answerId, confirmation: instr.text, clickedAt: instr.at });
    d = await call(ctx, 'POST', `/external/cryosparc/job-plans/${encodeURIComponent(id)}/start`, { body: { confirmed: true, instructed: true, confirmation: instr.text, answerId: ctx.answerId, clickToken, ...(p.carryOn ? { carryOn: true } : {}) } });
  } catch (err) {
    // Only a start the CryoEM module refused before doing anything, with the plan still usable, may be tried
    // again (a new record is made). Never after a 502 or a lost answer: the job may exist.
    if (err.status === 409 && err.code === 'not_confirmed') p.used = false;
    if (err.status === 502) {
      const jj = err.data && err.data.job;
      throw new Error(`${err.message}${jj ? ` (job ${line(jj.uid, jj.project, jj.workspace)})` : ''}. Do NOT try again: ${err.code === 'unknown' ? 'whether the job was queued is unknown; the person must look in the workspace in cryoSPARC' : 'the job was not queued'}.`);
    }
    throw err;
  }
  if (instr.key) usedInstructions.set(instr.key, Date.now());
  const j = d.job || {};
  const at = j.project && j.workspace ? page(ctx, `/browse/${j.project}-${j.workspace}-J*`) : '';
  const runText = p.carryOn ? await runStarted(ctx, d, { project: j.project || p.project, workspace: j.workspace || p.workspace, ...(p.runPlan ? { plan: p.runPlan } : {}), ...(p.diameter ? { diameter: p.diameter } : {}) }) : '';
  return `QUEUED: ${j.uid || '?'} (${j.type || '?'}) in ${line(j.project, j.workspace)}, status ${j.status || '?'}${j.lane ? `, lane ${j.lane}` : ''}. ${runText}`
    + (at ? `cryoSPARC link of the workspace (give it exactly like this): ${at}. ` : '')
    + 'Its results: cryosparc_job_results when it is done; its state: cryosparc_jobs.';
}
async function startExportPlan(ctx, id, p, instr) {
  const pool = ctx.coreApi && ctx.coreApi.pool;
  if (!pool) throw new Error('the person\'s instruction cannot be recorded here, so the CryoEM module could not check it');
  p.used = true;
  let d;
  try {
    const clickToken = await clicks.record(pool, { userId: ctx.userId, planId: id, chatId: ctx.chatId, answerId: ctx.answerId, confirmation: instr.text, clickedAt: instr.at });
    d = await call(ctx, 'POST', `/external/rawdata/export-plans/${encodeURIComponent(id)}/start`, { body: { confirmed: true, instructed: true, confirmation: instr.text, answerId: ctx.answerId, clickToken, ...(p.carryOn ? { carryOn: true } : {}) } });
  } catch (err) {
    // A refused start can be tried again; a lost answer must not be sent twice.
    if (!/timed out|cannot be reached|ECONN|socket/i.test(err.message)) p.used = false;
    throw err;
  }
  if (instr.key) usedInstructions.set(instr.key, Date.now());
  const e = d.export || {};
  const runText = await runStarted(ctx, d, { datasetId: e.datasetId || p.datasetId, project: e.projectUid, workspace: e.workspaceUid, diameter: p.diameter || null });
  return `QUEUED: export ${e.id || '?'} of dataset ${e.datasetId || '?'} — ${line(e.state && e.state.label, e.projectUid, e.workspaceUid)}. ${runText}`
    + (e.projectUid && e.workspaceUid && page(ctx, '/') ? `cryoSPARC link of the workspace (give it exactly like this): ${page(ctx, `/browse/${e.projectUid}-${e.workspaceUid}-J*`)}. ` : '')
    + 'Progress: cryosparc_export_progress, the CryoEM module\'s Raw data tab (the dataset\'s export history), and the e-mails cryoem sends.';
}
// A plan made at the person's instruction is queued at once; a refused start is said plainly, with the plan.
async function queueNow(ctx, id, kind) {
  const p = plans.get(id);
  const instr = instructionOf(ctx, p ? (p.kind === 'job' ? `job:${p.type || ''}` : 'export') : '');
  if (!p || !instr) return 'NOT QUEUED: no request of the person in this chat is waiting for it (none was made, or it was already queued earlier in this chat). Say so in one sentence, naming what was already queued if anything; they can say "run it" to queue another.';
  try {
    return await (kind === 'job' ? startJobPlan : startExportPlan)(ctx, id, p, instr);
  } catch (err) {
    return `NOT QUEUED: the CryoEM module refused to start it: ${err.message}. Say so plainly, with the reason; do not ask the person to confirm anything.`;
  }
}

// The newest plan of this person in this chat that is not used and not older than 15 minutes:
// { id, kind: 'export'|'job' } or null. Used by the answer loop when the person clicks "Yes, queue it".
function pendingFor(userId, chatId) {
  let best = null;
  for (const [id, p] of plans) {
    if (p.userId !== userId || p.chatId !== chatId || p.used || Date.now() - p.at > PLAN_MS) continue;
    if (!best || p.at > best.at) best = { id, kind: p.kind === 'job' ? 'job' : 'export', at: p.at };
  }
  return best;
}

function forget() {
  const now = Date.now();
  for (const [id, p] of plans) if (now - p.at > PLAN_MS * 2) plans.delete(id);
}

const ro = { kind: 'service', risk: 'reads only', status: 'tested' };

// --- runs that carry on by themselves (lib/cryoRuns.js) ---
// With carry_on, the person's one click starts a RUN in the CryoEM module: when its 2D Classification ends, the AI
// judges the classes itself, queues Select 2D, then a second 2D on the kept particles, judges those and queues the
// final Select 2D, without asking again; it stops and reports on any failure. The click is recorded (lib/clicks.js)
// so that the CryoEM module checks it before it starts the run.
const CARRY_ON_PARAM = 'true when the person asked the AI to carry on by itself after this (tune the 2D by iteration, choose the classes, Select 2D, the second 2D stage and the final selection, without asking again). The confirmation then says so.';
const CARRY_ON_TEXT = 'AFTER THIS THE AI CARRIES ON BY ITSELF, without asking: two 2D stages, each tuned by iteration. Stage A removes junk: the AI runs 2D (on a random subset first '
  + 'when there are many particles), judges every class (its image and numbers), then clears the same job, changes its settings and runs it again while that improves '
  + 'significantly (at most 5 times, stopping after 2 without a gain, within a GPU time limit); then Select 2D. Stage B does the same on the kept particles with a tighter '
  + 'mask and recentring, then the final Select 2D. Every iteration, with its settings, numbers and reason, and every class kept or dropped, is written into this chat; '
  + 'it stops on any failure, and the person can stop it at any moment. Say this in the plan you show.';
// The particle count of a particle job (Extract, Select 2D or a subset), from its results; null when unknown.
async function particleCount(ctx, project, job) {
  try {
    const r = await call(ctx, 'GET', `/external/cryosparc/projects/${project}/jobs/${job}/results`);
    const c = (r && (r.results || r).counts) || {};
    const n = c.particlesSelected ?? c.particlesExtracted ?? (c.outputs && c.outputs.split_0);
    return Number.isFinite(Number(n)) && Number(n) > 0 ? Number(n) : null;
  } catch (err) { return null; }
}
// A 2D Classification's settings from the particle count: classes (when not given, or when far too few for a big set:
// never cryoSPARC's default 50 on more than 1M particles), batch per class and online-EM iterations for big sets, and
// for a carry-on run on more particles than the runs tune on directly, a random subset first.
// The most 2D classes the CryoEM module takes (its job-types answer: 400 from cryoEM 0.1.172, 200 before), kept 10 minutes.
let classMaxSeen = null;
async function classMax(ctx) {
  if (classMaxSeen && Date.now() - classMaxSeen.at < 600000) return classMaxSeen.max;
  const d = await call(ctx, 'GET', '/external/cryosparc/job-types').catch(() => null);
  const max = require('./cryoRuns').classMaxIn(d);
  classMaxSeen = { at: Date.now(), max };
  return max;
}
async function twoDSettings(ctx, project, particlesJob, given, carryOn) {
  const runs = require('./cryoRuns');
  const n = await particleCount(ctx, project, particlesJob);
  const cap = await classMax(ctx);
  const classesFor = x => Math.min(cap, runs.classesFor(x));
  const out = {};
  const notes = [];
  const fmt = x => Number(x).toLocaleString('en-GB');
  if (n) {
    const rule = classesFor(n);
    if (given.classes === undefined) { out.classes = rule; notes.push(`${rule} classes, set by the system for ${fmt(n)} particles`); }
    else if (n > runs.BIG_SET && given.classes < Math.min(150, rule)) { out.classes = rule; notes.push(`${given.classes} classes is far too few for ${fmt(n)} particles: raised to ${rule}`); }
    const big = runs.bigSetParams(n);
    if (big.batchPerClass && given.batchPerClass === undefined) { out.batchPerClass = big.batchPerClass; out.onlineEmIterations = given.onlineEmIterations ?? big.onlineEmIterations; notes.push(`batch ${big.batchPerClass} per class and ${out.onlineEmIterations} online-EM iterations for a set this big`); }
  } else if (given.classes === undefined) notes.push('the particle count could not be read: cryoSPARC\'s default 50 classes are used; give classes if the set is large');
  const diameter = given.maskDiameterA ? Math.round(given.maskDiameterA / 1.3) : null;
  if (carryOn && n && n > runs.SUBSET_OVER) {
    const count = runs.SUBSET_COUNT;
    return {
      params: out, diameter,
      subset: { count },
      runPlan: { stage: 'A', fullParticlesJob: particlesJob, fullParticles: n, classMax: cap, ...(diameter ? { diameter } : {}) },
      note: `SUBSET FIRST: ${fmt(n)} particles is too many to tune the 2D on directly, so the run starts with a random subset of ${fmt(count)} particles of ${particlesJob} (the job queued now), tunes stage A on it (${classesFor(count)} classes), then runs all ${fmt(n)} particles with the best settings and ${classesFor(n)} classes${runs.bigSetParams(n).batchPerClass ? ', batch 200 per class and 40 online-EM iterations' : ''}. Say this.`
    };
  }
  return { params: out, diameter, note: notes.length ? `2D SETTINGS: ${notes.join('; ')}. Say this.` : '' };
}
async function runStarted(ctx, d, where) {
  if (!d || !d.runId) return '';
  try {
    await require('./cryoRuns').remember(ctx.coreApi.pool, { runId: d.runId, userId: ctx.userId, chatId: ctx.chatId, ...where });
  } catch (err) {
    return `RUN ${d.runId} started in the CryoEM module, but the AI could not note it (${err.code || err.message}): its reports will not come into this chat. `;
  }
  return `RUN ${d.runId} started: the AI carries on by itself from here and writes each decision into this chat. To stop it: cryosparc_run_stop. `;
}
// The reasons of the classes kept, from this chat's last cryosparc_2d_classes of that job (null when there is none).
const judged = new Map(); // `${userId}:${project}:${job}` -> { at, why, keep }
function keepWhy(ctx, project, job, keep) {
  const j = judged.get(`${ctx.userId}:${project}:${job}`);
  if (!j || Date.now() - j.at > 6 * 3600 * 1000) return null;
  const same = j.keep.length === keep.length && j.keep.every((n, i) => n === keep[i]);
  return same ? j.why : `Classes ${keep.join(', ')} kept (the person's choice; the AI's own choice was ${j.keep.join(', ') || 'none'}).\n${j.why}`.slice(0, 2000);
}
// --- Materials and methods: the experiment's facts and the job chain, as text for the model ---
const factVal = (f) => {
  if (!f || typeof f !== 'object') return '';
  const st = String(f.status || '').toLowerCase();
  if (st === 'missing' || f.value === undefined || f.value === null || f.value === '') return 'MISSING';
  const v = Array.isArray(f.value) ? f.value.join(', ') : typeof f.value === 'object' ? JSON.stringify(f.value) : String(f.value);
  const shown = /date$|_at$|^date/.test(String(f.key || '')) && /^\d{4}-\d{2}-\d{2}/.test(v) ? formatDate(v) : v;
  return `${shown}${f.unit ? ` ${f.unit}` : ''}`;
};
const factLine = f => `- ${f.label || f.key}: ${factVal(f)}${factVal(f) !== 'MISSING' ? ` (${[f.status === 'entered' ? 'entered by hand' : f.status, f.source].filter(Boolean).join(', ')})` : ''}`;
const factLines = facts => (Array.isArray(facts) && facts.length ? facts.map(factLine).join('\n') : '- (no facts recorded)');
function methodsFactsText(d) {
  const e = (d && d.experiment) || {};
  const fac = e.facility || {};
  const out = [`Experiment ${e.id ?? '?'}: ${e.title || '(no title)'}`,
    `- Facility (where the data were collected): ${fac.name || 'MISSING'}`,
    `- Microscope (as recorded on the experiment): ${e.microscope || 'MISSING'}`,
    line(e.visit && `- Visit: ${e.visit}`, (e.startDate || e.endDate) && `dates ${[e.startDate, e.endDate].filter(Boolean).map(formatDate).join(' to ')}`),
    `Acknowledgement wording of the facility: ${fac.acknowledgement ? `"${fac.acknowledgement}" (use it exactly as written)` : 'MISSING'}`];
  const samples = Array.isArray(d && d.samples) ? d.samples : [];
  out.push('', `Samples taken forward: ${samples.length}`);
  for (const s of samples) {
    out.push(`Sample ${s.name || '?'}${s.lineId !== undefined && s.lineId !== null ? ` (line ${s.lineId})` : ''}${s.restricted ? ' - restricted: only its name and grid preparation may be used' : ''}`, factLines(s.facts));
  }
  const sets = Array.isArray(d && d.datasets) ? d.datasets : [];
  out.push('', `Datasets: ${sets.length}`);
  for (const x of sets) {
    const pr = x.processing;
    out.push(`Dataset ${x.label || x.id || '?'}: ${x.kind || 'kind MISSING'}${x.lineId !== undefined && x.lineId !== null ? ` (sample line ${x.lineId})` : ''}`, factLines(x.facts),
      pr && pr.project && pr.finalJob ? `- Processing: cryoSPARC ${pr.project}${pr.workspace ? ` ${pr.workspace}` : ''}, final job ${pr.finalJob} (read the chain with cryosparc_job_chain)`
        : '- Processing: MISSING (no final cryoSPARC job recorded, or not visible to this person)');
  }
  if (Array.isArray(d && d.problems) && d.problems.length) out.push('', `Not available: ${d.problems.join('; ')}`);
  out.push('', 'Every MISSING value is written as [to check: <what>] in the text, never guessed.');
  return out.join('\n');
}
// cryoSPARC's names of its job types, for the text (a type not here keeps the record's title or type).
const JOB_NAMES = { import_movies: 'Import Movies', import_micrographs: 'Import Micrographs', patch_motion_correction_multi: 'Patch Motion Correction',
  patch_ctf_estimation_multi: 'Patch CTF Estimation', ctffind4: 'CTFFIND4', curate_exposures_v2: 'Curate Exposures', blob_picker_gpu: 'Blob Picker',
  template_picker_gpu: 'Template Picker', topaz_extract: 'Topaz Extract', inspect_picks_v2: 'Inspect Picks', extract_micrographs_multi: 'Extract From Micrographs',
  downsample_particles: 'Downsample Particles', class_2D_new: '2D Classification', class_2D: '2D Classification', select_2D: 'Select 2D Classes',
  homo_abinit: 'Ab-Initio Reconstruction', hetero_refine: 'Heterogeneous Refinement', homo_refine_new: 'Homogeneous Refinement',
  nonuniform_refine_new: 'Non-Uniform Refinement', new_local_refine: 'Local Refinement', ctf_refine_global: 'Global CTF Refinement',
  ctf_refine_local: 'Local CTF Refinement', reference_motion_correction: 'Reference Based Motion Correction', local_resolution: 'Local Resolution Estimation',
  class_3D: '3D Classification', sharpen: 'Sharpening Tools', denoise_train: 'Micrograph Denoiser', orientation_diagnostics: 'Orientation Diagnostics' };
const yesNo = v => (v === true ? 'yes' : v === false ? 'no' : v === undefined || v === null || v === '' ? 'MISSING' : v);
function jobChainText(p, j, d) {
  const jobs = Array.isArray(d && d.jobs) ? d.jobs : [];
  const out = [`Chain of jobs to ${p} ${j}: ${jobs.length} jobs${d && d.version ? `; cryoSPARC version ${d.version}` : '; cryoSPARC version MISSING'}`];
  for (const x of jobs) {
    const params = Array.isArray(x.params) ? x.params : [];
    const set = params.map(q => `${q.title || q.name} = ${q.value === undefined || q.value === null || q.value === '' ? '(empty)' : Array.isArray(q.value) ? q.value.join(', ') : `${q.value}${q.unit ? ` ${q.unit}` : ''}`}${q.isDefault ? ' (default)' : ''}`);
    const counts = x.counts || {};
    const name = JOB_NAMES[x.type] || x.type || '?';
    const own = x.title && x.title !== x.type && x.title !== name && !new RegExp(`^${String(x.type || '').replace(/\W/g, '\\$&')}\\s+J\\d+$`).test(x.title);
    out.push(`${x.uid || '?'} ${name}${own ? ` (titled "${x.title}")` : ''}${x.version && x.version !== (d && d.version) ? ` (cryoSPARC ${x.version})` : ''}`
      + `${x.inputs && x.inputs.length ? `; inputs ${x.inputs.join(', ')}` : ''}`
      + `${counts.micrographs !== undefined && counts.micrographs !== null ? `; micrographs ${counts.micrographs}` : ''}`
      + `${counts.particles !== undefined && counts.particles !== null ? `; particles ${counts.particles}` : ''}`
      + `${Number(x.pixelA) > 0 ? `; ${/extract/.test(x.type || '') ? 'particle' : /refine|abinit/.test(x.type || '') ? 'map' : 'output'} pixel ${x.pixelA} Å/px` : ''}`
      + `${x.completedAt ? `; completed ${formatDate(x.completedAt)}` : ''}`
      + `${set.length ? `\n  settings: ${set.join('; ')}` : ''}`);
  }
  const m = (d && d.motion) || {};
  out.push(`Motion correction: dose weighting ${yesNo(m.doseWeighting)}; EER fractions ${yesNo(m.eerFractions)}; gain reference used ${yesNo(m.gainRef)}`);
  if (Array.isArray(d && d.problems) && d.problems.length) out.push(`Not available: ${d.problems.join('; ')}`);
  return out.join('\n');
}

const TOOLS = [
  {
    ...ro,
    key: 'cryosparc_projects',
    name: 'cryoSPARC: my projects',
    what: 'Lists the cryoSPARC projects the person may see (through the CryoEM module, with their own rights): number, title, folder, group, owner, whether they can add to it.',
    example: 'Which cryoSPARC projects do I have?',
    sees: 'Only what the CryoEM module shows this person.',
    definition: {
      name: 'cryosparc_projects',
      description: 'Lists the cryoSPARC projects this person may see: uid (P<n>), title, folder, group, owner, and whether they can add a workspace. Optional search text. '
        + 'Not for a question about one project or workspace ("where is P12", "what was done in W3"): use cryosparc_project_summary for that.',
      parameters: { type: 'object', properties: { search: { type: 'string', description: 'Part of a title, folder or uid (optional)' } } }
    },
    labelFor: () => 'cryoSPARC projects',
    run: async (args, ctx) => {
      const d = await call(ctx, 'GET', '/external/cryosparc/projects');
      const q = String(args.search || '').trim().toLowerCase();
      const rows = (d.projects || []).filter(p => !q || `${p.uid} ${p.title} ${p.folder} ${p.group}`.toLowerCase().includes(q));
      return `cryoSPARC projects (${rows.length}):\n${list(rows, p => line(p.uid, p.title, p.folder, p.group && `group ${p.group}`, p.owner && `owner ${p.owner}`, p.state, p.canWrite ? 'you can add a workspace' : `you cannot export into it${p.cannotWriteWhy ? `: ${p.cannotWriteWhy}` : ''}`, p.link))}`;
    }
  },
  {
    ...ro,
    key: 'cryosparc_jobs',
    name: 'cryoSPARC: workspaces and jobs',
    what: 'Lists the workspaces of a cryoSPARC project, or the jobs of a workspace, with their type and state (through the CryoEM module, with the person\'s own rights).',
    example: 'What is running in P12 W3?',
    sees: 'Only projects the CryoEM module shows this person.',
    definition: {
      name: 'cryosparc_jobs',
      description: 'With project only: lists its workspaces. With project and workspace: lists that workspace\'s jobs (uid, type, title, status, times). '
        + 'A bare list: to say where a project is or what was done in a workspace (counts, resolution, files on disk), use cryosparc_project_summary instead.',
      parameters: { type: 'object', properties: { project: { type: 'string', description: 'Project uid, e.g. P12' }, workspace: { type: 'string', description: 'Workspace uid, e.g. W3 (optional)' } }, required: ['project'] }
    },
    labelFor: a => `cryoSPARC ${[a.project, a.workspace].filter(Boolean).join(' ')}`,
    run: async (args, ctx) => {
      const p = String(args.project || '').trim().toUpperCase();
      if (!UID_RE.test(p)) throw new Error('give the project as P<number>, e.g. P12');
      if (args.workspace) {
        const w = String(args.workspace).trim().toUpperCase();
        if (!WUID_RE.test(w)) throw new Error('give the workspace as W<number>, e.g. W3');
        const d = await call(ctx, 'GET', `/external/cryosparc/projects/${p}/workspaces/${w}/jobs`);
        const at = page(ctx, `/browse/${p}-${w}-J*`);
        return `Jobs in ${p} ${w}${at ? ` (cryoSPARC page ${at})` : ''}:\n${list(d.jobs || [], j => line(j.uid, j.type, j.title, j.status, j.queueMessage, j.error, j.createdAt && `made ${j.createdAt}`, j.endedAt && `ended ${j.endedAt}`), 120)}`;
      }
      const d = await call(ctx, 'GET', `/external/cryosparc/projects/${p}/workspaces`);
      const at = page(ctx, `/browse/${p}-W*`);
      return `Workspaces of ${p}${at ? ` (cryoSPARC page ${at})` : ''}:\n${list(d.workspaces || [], w => line(w.uid, w.title, `${w.jobCount ?? w.jobs ?? '?'} jobs`, w.createdAt && `made ${w.createdAt}`, page(ctx, `/browse/${p}-${w.uid}-J*`)))}`;
    }
  },
  {
    ...ro,
    key: 'rawdata_datasets',
    name: 'Raw data: my datasets',
    what: 'Finds the person\'s raw data datasets (the CryoEM module\'s Raw data tab) by name, with their latest export to cryoSPARC.',
    example: 'Find the dataset Demo_Session_1.',
    sees: 'Only datasets the CryoEM module shows this person.',
    definition: {
      name: 'rawdata_datasets',
      description: 'Finds raw data datasets (cryo-EM sessions) this person may see, by part of their name: id, name, folder, scan state and latest cryoSPARC export.',
      parameters: { type: 'object', properties: { search: { type: 'string', description: 'Words of the dataset name or folder, e.g. Demo_Session_1 or "Demo Session"; empty: the most recent' } } }
    },
    labelFor: a => `Raw data: ${String(a.search || '').slice(0, 40)}`,
    run: async (args, ctx) => {
      const d = await call(ctx, 'GET', '/external/rawdata/datasets', { params: { search: String(args.search || '').slice(0, 100), limit: 20 } });
      const ds = d.datasets || [];
      return `Datasets: ${ds.length}${d.total > ds.length ? ` shown of ${d.total} (say more of the name to narrow it)` : ''}\n${list(ds, s => L(`id ${s.id}`, s.name, s.path, s.movies !== undefined && s.movies !== null && `${s.movies} movies`,
        s.gridSquares !== undefined && s.gridSquares !== null && (s.gridSquares ? `${s.gridSquares} grid squares` : 'no GridSquare folders'), s.scanState || s.scan, s.why,
        s.latestExport && `latest export: ${line(s.latestExport.state ? s.latestExport.state.label : s.latestExport.status, s.latestExport.projectUid && `project ${s.latestExport.projectUid}`, s.latestExport.workspaceUid)}`))}`;
    }
  },
  {
    ...ro,
    key: 'cryosparc_export_options',
    name: 'cryoSPARC export: options of a dataset',
    what: 'Reads what the Export to cryoSPARC form would fill in for a dataset: the movie sets, gain, pixel size, voltage, dose and Cs read from the acquisition file, projects to add to, the proposed folder, GPUs, and why an export is not possible.',
    example: 'What would an export of Demo_Session_1 use?',
    sees: 'Only datasets the CryoEM module shows this person.',
    definition: {
      name: 'cryosparc_export_options',
      description: 'For one dataset (its id from rawdata_datasets): the movie sets (candidates), the suggested one, gains, the values read from the acquisition file (pixel size, voltage, dose, Cs) and their problems, the projects one can add a workspace to, the proposed folder for a new project, GPUs, and whether an export is blocked and why.',
      parameters: { type: 'object', properties: { dataset: { type: 'integer', description: 'Dataset id' } }, required: ['dataset'] }
    },
    labelFor: a => `Export options of dataset ${a.dataset}`,
    maxResultChars: 12000,
    run: async (args, ctx) => {
      const id = Number(args.dataset);
      if (!Number.isInteger(id) || id < 1) throw new Error('give the dataset id from rawdata_datasets');
      const d = await call(ctx, 'GET', `/external/rawdata/datasets/${id}/export-options`);
      const v = d.values || {};
      const lists = d.lists || {};
      return [
        `Export options for dataset ${id}${d.dataset ? ` (${d.dataset.name || d.dataset})` : ''}:`,
        d.blocked ? `BLOCKED: ${d.blocked}` : '',
        `Movie sets: ${list(d.candidates || [], c => line(`key ${c.key}`, c.pattern, (c.files ?? c.count) !== undefined && `${c.files ?? c.count} movies`, c.sample, c.key === d.suggested ? 'SUGGESTED' : ''))}`,
        `Gain for the suggested movies: ${v.gain || 'none on record (ask the person: never choose "none" yourself)'}${(d.gains || []).length ? `; gains seen: ${(d.gains || []).map(g => g.path || g.name || g).join(', ')}` : ''}`,
        v.error ? `Values: could not be read (${v.error})` : `Values from the acquisition file: ${list(v.values || [], x => line(x.label || x.key, x.value === null || x.value === '' || x.value === undefined ? 'MISSING' : `${x.value}${x.unit ? ` ${x.unit}` : ''}`))}`,
        (v.problems || []).length ? `Value problems: ${v.problems.join('; ')}` : '',
        lists.problem ? `cryoSPARC lists: ${lists.problem}` : `Projects one can add a workspace to: ${list(lists.projects || [], p => line(p.uid, p.title, p.folder || p.dir, p.groupName && `group ${p.groupName}`))}`,
        lists.places ? `Folders a NEW project can go in: ${list(lists.places || [], placeText)}` : '',
        d.gpu ? `GPUs per GPU job: ${d.gpu.gpus ?? d.gpu.problem}` : ''
      ].filter(Boolean).join('\n');
    }
  },
  {
    key: 'cryosparc_export_plan',
    kind: 'service',
    risk: 'checks only (makes nothing)',
    status: 'tested',
    name: 'cryoSPARC export: prepare (plan)',
    what: 'Has the CryoEM module check an export of a dataset to cryoSPARC and keep it as a plan, without making anything. The AI then shows the plan and asks the person to confirm with a click.',
    example: 'Prepare the standard pipeline for Demo_Session_1 into P12, new workspace, cut-off 7 Å.',
    sees: 'Only datasets and projects the CryoEM module shows this person.',
    definition: {
      name: 'cryosparc_export_plan',
      description: 'Prepares the standard export of a dataset to cryoSPARC (Import Movies, Patch Motion Correction, Patch CTF, Curate Exposures, Micrograph Denoiser, optionally Junk Detector): '
        + 'the CryoEM module checks it and, when the person asked for the export, queues it at once (no confirmation is asked). Call it as soon as the person asks; '
        + 'then tell them what was queued (export, project, workspace) from the result.',
      parameters: {
        type: 'object',
        properties: {
          dataset: { type: 'integer', description: 'Dataset id (rawdata_datasets)' },
          candidate: { type: 'string', description: 'Movie set key (cryosparc_export_options); default: the suggested one' },
          gain: { type: 'string', description: 'Gain path from the options; "" for none (already gain-corrected); default: the gain on record' },
          project: { type: 'string', description: 'Existing project uid (P<n>) to add a new workspace to; leave out for a new project' },
          project_title: { type: 'string', description: 'Title of a new project (default: the dataset name)' },
          parent: { type: 'string', description: 'Folder for a NEW project: one of the folders cryosparc_export_options lists (ask the person if it is not clear)' },
          workspace_title: { type: 'string', description: 'Workspace title (default: the dataset name)' },
          ctf_cutoff_A: { type: 'number', description: 'Curate Exposures: CTF fit resolution cut-off in Å (exposures worse than this are left out; the job then finishes by itself). Leave out only if the person wants to curate by hand.' },
          last_job: { type: 'string', enum: ['import', 'motion', 'ctf', 'curate', 'denoise', 'junk'], description: 'The last job of the chain (default denoise): e.g. "ctf" for import, motion correction and CTF only. The jobs after it are not made.' },
          denoise: { type: 'boolean', description: 'Micrograph Denoiser (default true)' },
          junk: { type: 'boolean', description: 'Micrograph Junk Detector (default false)' },
          values: { type: 'object', description: 'Only values the person gave or confirmed: psize_A, accel_kv, cs_mm, total_dose_e_per_A2', properties: { psize_A: { type: 'number' }, accel_kv: { type: 'number' }, cs_mm: { type: 'number' }, total_dose_e_per_A2: { type: 'number' } } },
          pick_min_diameter_A: { type: 'number', description: 'Blob Picker in the export: smallest particle diameter in Å (with pick_max_diameter_A). The export then picks and extracts, so a 2D Classification can follow; without it the export makes no particles unless the dataset has an earlier diameter.' },
          pick_max_diameter_A: { type: 'number', description: 'Blob Picker in the export: largest particle diameter in Å' },
          box_px: { type: 'integer', description: 'Only when the person chose another extraction box (px, even). Leave out: the module sets the box and Fourier crop of cryoem_box_plan for 2D (box about 2 x the largest diameter, crop to about 2.4 Å/px).' },
          crop_px: { type: 'integer', description: 'Only when the person chose another Fourier crop (px, even, at most the box; equal to the box = no crop). Leave out for the cryoem_box_plan value.' },
          carry_on: { type: 'boolean', description: CARRY_ON_PARAM }
        },
        required: ['dataset']
      }
    },
    labelFor: a => `Prepare cryoSPARC export of dataset ${a.dataset}`,
    maxResultChars: 8000,
    run: async (args, ctx) => {
      forget();
      const id = Number(args.dataset);
      if (!Number.isInteger(id) || id < 1) throw new Error('give the dataset id from rawdata_datasets');
      const o = await call(ctx, 'GET', `/external/rawdata/datasets/${id}/export-options`);
      if (o.blocked) throw new Error(`this dataset cannot be exported now: ${o.blocked}`);
      const ov = o.values || {};
      const lists = o.lists || {};
      const valueOf = k => { const x = (ov.values || []).find(y => y.key === k); return x && x.value !== '' && x.value !== undefined ? x.value : null; };
      const given = args.values && typeof args.values === 'object' ? args.values : {};
      const imp = {};
      for (const k of ['psize_A', 'accel_kv', 'cs_mm', 'total_dose_e_per_A2']) {
        const v = given[k] !== undefined ? Number(given[k]) : valueOf(k);
        if (v === null || !Number.isFinite(Number(v))) throw new Error(`${k} is not known for this dataset${ov.error ? ` (${ov.error})` : ''}: ask the person for it`);
        imp[k] = Number(v);
      }
      const existing = args.project ? String(args.project).trim().toUpperCase() : null;
      if (existing && !UID_RE.test(existing)) throw new Error('give the project as P<number>, e.g. P12');
      let projectId = null;
      if (existing) {
        const pr = (lists.projects || []).find(x => String(x.uid).toUpperCase() === existing);
        if (!pr) throw new Error(`${existing} is not among the projects this export can add a workspace to: ${(lists.projects || []).map(x => x.uid).join(', ') || 'none'}`);
        projectId = pr.id;
      }
      const places = (lists.places || []).map(placeOf).filter(Boolean);
      const parent = existing ? null : (args.parent ? String(args.parent) : null);
      if (!existing && !parent) throw new Error(`a NEW project needs a folder: ask the person with ask_user, with these folders as choices: ${places.join(' | ') || '(none offered)'}`);
      if (!existing && places.length && !places.includes(parent)) throw new Error(`the folder must be one of: ${places.join(' | ')}`);
      const cutoff = args.ctf_cutoff_A === undefined || args.ctf_cutoff_A === null || args.ctf_cutoff_A === '' ? null : Number(args.ctf_cutoff_A);
      if (cutoff !== null && !(cutoff > 0 && cutoff < 100)) throw new Error('the CTF fit cut-off is in Å, between 0 and 100 (for example 7)');
      const datasetName = (o.dataset && (o.dataset.name || o.dataset)) || `dataset ${id}`;
      const dmin = args.pick_min_diameter_A === undefined || args.pick_min_diameter_A === null ? null : Number(args.pick_min_diameter_A);
      const dmax = args.pick_max_diameter_A === undefined || args.pick_max_diameter_A === null ? null : Number(args.pick_max_diameter_A);
      if ((dmin === null) !== (dmax === null)) throw new Error('give both pick_min_diameter_A and pick_max_diameter_A (Å), or neither');
      if (dmin !== null && !(dmin > 0 && dmin < dmax && dmax < 2000)) throw new Error('the picking diameters are in Å, smallest first, e.g. 120 and 150');
      const pick = dmin === null ? null : { on: true, minDiameterA: dmin, maxDiameterA: dmax };
      // Box and Fourier crop for the export's Extract: those of cryoem_box_plan for 2D (computed here, never by the model),
      // from the motion-corrected micrograph pixel (the import pixel, divided by the EER upsampling factor for EER movies).
      const extract = pick ? boxForExport(args, imp.psize_A, dmax, (o.candidates || []).find(c => c.key === (args.candidate || o.suggested)), valueOf) : null;
      // cryoem: a job turned off turns off those after it.
      const CHAIN = ['import', 'motion', 'ctf', 'curate', 'denoise', 'junk'];
      const upTo = args.last_job && CHAIN.includes(args.last_job) ? CHAIN.indexOf(args.last_job) : 4;
      const body = {
        candidate: args.candidate || o.suggested,
        gain: args.gain !== undefined ? String(args.gain) : (ov.gain || ''),
        ...(parent ? { parent } : {}),
        form: {
          mode: existing ? 'existing' : 'new',
          ...(existing ? { projectId } : { projectTitle: args.project_title || datasetName }),
          workspaceTitle: args.workspace_title || datasetName,
          import: imp,
          motion: { on: upTo >= 1 }, ctf: { on: upTo >= 2 },
          curate: { on: upTo >= 3, ctf_fit_max: cutoff },
          denoise: { on: upTo >= 4 && args.denoise !== false },
          junk: { on: upTo >= 5 || (upTo >= 4 && args.junk === true) },
          ...(pick ? { pick } : {}),
          ...(extract && extract.form ? { extract: extract.form } : {}),
          queue: true
        }
      };
      const d = await call(ctx, 'POST', `/external/rawdata/datasets/${id}/export-plans`, { body });
      if (!d.planId) throw new Error('the CryoEM module did not return a plan');
      plans.set(String(d.planId), { kind: 'export', userId: ctx.userId, chatId: ctx.chatId, at: Date.now(), used: false, carryOn: args.carry_on === true, datasetId: id, diameter: dmax });
      const queued = await queueNow(ctx, String(d.planId), 'export');
      return [
        `PLAN ${d.planId} (checked by the CryoEM module):`,
        summaryText(d.summary),
        extract ? extract.text : '',
        args.carry_on === true ? CARRY_ON_TEXT : '',
        (d.problems || []).length ? `Problems: ${d.problems.join('; ')}` : '',
        '',
        queued,
        'Tell the person in a few lines what was queued (or why not), with the numbers and link exactly as given. Ask nothing.'
      ].filter(x => x !== '').join('\n');
    }
  },
  {
    key: 'cryosparc_export_start',
    kind: 'service',
    risk: 'queues jobs in cryoSPARC',
    status: 'tested',
    name: 'cryoSPARC export: start a plan',
    what: 'Starts an export plan in cryoSPARC through the CryoEM module, the same export as its Export button, when the person asked for it in the chat (cryosparc_export_plan already does this at once).',
    example: 'Export dataset 12 to cryoSPARC.',
    sees: 'Starts only a plan of this person in this chat, at their own request.',
    definition: {
      name: 'cryosparc_export_start',
      description: 'Starts a plan made by cryosparc_export_plan that is not queued yet (for example after a refused start). Allowed when the person asked for the export in this chat. '
        + 'Afterwards tell them it was queued and how to follow its progress (cryosparc_export_progress, the CryoEM module\'s Raw data tab, and e-mails).',
      parameters: { type: 'object', properties: { plan: { type: 'string', description: 'The plan id' } }, required: ['plan'] }
    },
    labelFor: a => `Start cryoSPARC export plan ${a.plan}`,
    run: async (args, ctx) => {
      forget();
      const id = String(args.plan || '').trim();
      const p = plans.get(id);
      if (!p || p.kind === 'job' || p.userId !== ctx.userId || p.chatId !== ctx.chatId) throw new Error('there is no such plan in this chat (plans last 15 minutes and are lost when the AI restarts): make the plan again');
      if (p.used) throw new Error('this plan was already started; do not start it again');
      if (Date.now() - p.at > PLAN_MS) throw new Error('this plan is older than 15 minutes: make it again');
      const instr = instructionOf(ctx, 'export');
      if (!instr) throw new Error('NOT STARTED: no request of the person in this chat is waiting for this export (none, or it was already queued). Say so in one sentence; they can say "run it".');
      return startExportPlan(ctx, id, p, instr);
    }
  },
  {
    ...ro,
    key: 'cryosparc_export_progress',
    name: 'cryoSPARC export: progress',
    what: 'Shows the exports of a dataset to cryoSPARC and the state of each job (through the CryoEM module).',
    example: 'How is the export of Demo_Session_1 going?',
    sees: 'Only datasets the CryoEM module shows this person.',
    definition: {
      name: 'cryosparc_export_progress',
      description: 'The exports of one dataset to cryoSPARC, newest first: state, project, workspace, and each job (Import, Motion, CTF, Curate, Denoiser...) with its cryoSPARC status, plus sharing.',
      parameters: { type: 'object', properties: { dataset: { type: 'integer', description: 'Dataset id' } }, required: ['dataset'] }
    },
    labelFor: a => `cryoSPARC export progress of dataset ${a.dataset}`,
    run: async (args, ctx) => {
      const id = Number(args.dataset);
      if (!Number.isInteger(id) || id < 1) throw new Error('give the dataset id from rawdata_datasets');
      const d = await call(ctx, 'GET', `/external/rawdata/datasets/${id}/exports`);
      return `Exports of dataset ${id}:\n${list(d.exports || [], e => [
        line(`export ${e.id}`, e.createdAt, e.createdByName, e.origin === 'ai' ? 'started from the AI chat' : '', e.state && e.state.label, e.projectUid, e.workspaceUid,
          e.projectUid && e.workspaceUid && page(ctx, `/browse/${e.projectUid}-${e.workspaceUid}-J*`), e.projectGone && `project ${e.projectGone}`),
        ...(e.jobs || []).map(j => `   ${line(j.label || j.key, j.uid, j.status, j.queueMessage, j.error)}`),
        e.sharing ? `   sharing: ${line(e.sharing.state, e.sharing.why)}` : ''
      ].filter(Boolean).join('\n'), 10)}`;
    }
  }
];

// --- cryoSPARC jobs: the allow-list approved by the user (05/12/2026) --------------
// Only these job types, only the settings listed, only into an existing workspace
// of a project the person can write to, with inputs from completed jobs of that
// workspace; the CryoEM module enforces all of it again, with its own ranges and a
// limit of AI jobs per person. Plan -> the person's click on "Yes, queue it" ->
// start, as for the export; the click is also recorded (lib/clicks.js) so the
// CryoEM module checks it itself.
const JOB_TYPES = {
  pick_blob: { label: 'Blob Picker', inputs: ['exposures'], settings: 'min_diameter_A, max_diameter_A' },
  extract: { label: 'Extract From Micrographs', inputs: ['exposures', 'particles'], settings: 'box_px, fourier_crop_px (optional)' },
  class2d: { label: '2D Classification', inputs: ['particles'], settings: 'classes (2-400; leave it out and the system sets it from the particle count), mask_diameter_A, batch_per_class, online_em_iterations' },
  select2d: { label: 'Select 2D Classes', inputs: ['classes'], optional: ['particles'], settings: 'keep (the class numbers kept by cryosparc_2d_classes or chosen by the person, from 0)' },
  abinit: { label: 'Ab-Initio Reconstruction (1 class, C1)', inputs: ['particles'], settings: 'none' },
  nu_refine: { label: 'Non-Uniform Refinement (symmetry O)', inputs: ['particles', 'volume'], settings: 'ctf_refine (true/false)' },
  ctf_global: { label: 'Global CTF Refinement', inputs: ['particles', 'volume'], settings: 'none (defaults)' },
  ctf_local: { label: 'Local CTF Refinement', inputs: ['particles', 'volume'], settings: 'none (defaults)' },
  local_resolution: { label: 'Local Resolution Estimation', inputs: ['volume', 'mask'], settings: 'none (defaults)' }
};
const SETTING_KEYS = { min_diameter_A: 'minDiameterA', max_diameter_A: 'maxDiameterA', box_px: 'boxPx', fourier_crop_px: 'fourierCropPx', classes: 'classes', mask_diameter_A: 'maskDiameterA', batch_per_class: 'batchPerClass', online_em_iterations: 'onlineEmIterations', keep: 'keep', ctf_refine: 'ctfRefine' };
const SETTINGS_OF = {
  pick_blob: ['min_diameter_A', 'max_diameter_A'], extract: ['box_px', 'fourier_crop_px'], class2d: ['classes', 'mask_diameter_A', 'batch_per_class', 'online_em_iterations'],
  select2d: ['keep'], abinit: [], nu_refine: ['ctf_refine'], ctf_global: [], ctf_local: [], local_resolution: []
};
const num = (x, d = 2) => (x === null || x === undefined || x === '' || !Number.isFinite(Number(x)) ? null : Number(Number(x).toFixed(d)));
const ang = x => (num(x) === null ? null : `${num(x)} Å`);

function jobSettings(type, given) {
  const out = {};
  const g = given && typeof given === 'object' ? given : {};
  for (const k of Object.keys(g)) {
    if (!SETTINGS_OF[type].includes(k)) throw new Error(`${k} cannot be set for ${JOB_TYPES[type].label}; it takes: ${JOB_TYPES[type].settings}`);
    const v = g[k];
    if (k === 'keep') {
      if (!Array.isArray(v) || !v.length || v.some(n => !Number.isInteger(Number(n)) || Number(n) < 0)) throw new Error('keep: give the class numbers to keep (from cryosparc_2d_classes, or the person\'s choice), e.g. [0, 3, 7]');
      out.keep = [...new Set(v.map(Number))].sort((a, b) => a - b);
    } else if (k === 'ctf_refine') {
      out.ctfRefine = v === true || v === 'true';
    } else {
      if (!Number.isFinite(Number(v))) throw new Error(`${k} must be a number`);
      out[SETTING_KEYS[k]] = Number(v);
    }
  }
  if (type === 'pick_blob' && (out.minDiameterA === undefined || out.maxDiameterA === undefined)) throw new Error('the Blob Picker needs min_diameter_A and max_diameter_A (Å)');
  if (type === 'pick_blob' && !(out.minDiameterA < out.maxDiameterA)) throw new Error('min_diameter_A must be smaller than max_diameter_A');
  if (type === 'extract' && out.boxPx === undefined) throw new Error('Extract needs box_px (an even number of pixels)');
  if (type === 'select2d' && !out.keep) throw new Error('Select 2D needs keep: the class numbers to keep (judge the classes with cryosparc_2d_classes first, or use the person\'s choice)');
  return out;
}

function jobPlanText(s) {
  if (!s || typeof s !== 'object' || !s.project) return summaryText(s);
  const name = n => Object.keys(SETTING_KEYS).find(k => SETTING_KEYS[k] === n) || n;
  return [
    `- Job: ${s.label || s.type}${s.cryosparcType ? ` (${s.cryosparcType})` : ''}${s.title ? `, title "${s.title}"` : ''}`,
    `- Where: ${line(`${s.project.uid}${s.project.title ? ` ${s.project.title}` : ''}`, s.workspace && `${s.workspace.uid}${s.workspace.title ? ` ${s.workspace.title}` : ''}`)}`,
    ...(Array.isArray(s.inputs) ? s.inputs.map(i => `- Input ${i.key || i.slot}: ${line(i.job, i.output, i.items !== undefined && i.items !== null && `${i.items} items`)}`) : []),
    `- Settings: ${s.params && Object.keys(s.params).length ? Object.entries(s.params).map(([k, v]) => `${name(k)} ${Array.isArray(v) ? v.join(', ') : v}`).join('; ') : 'defaults'}`,
    s.lane || s.gpus ? `- Runs on: ${line(s.lane && `lane ${s.lane}`, s.gpus && `${s.gpus} GPU`)}` : ''
  ].filter(Boolean).join('\n');
}

const COUNT_LABEL = { exposuresIn: 'exposures in', exposuresAccepted: 'exposures accepted', particlesPicked: 'particles picked', particlesExtracted: 'particles extracted', particlesSelected: 'particles selected', particles: 'particles' };
function inputsText(inputs) {
  if (!inputs) return '';
  if (Array.isArray(inputs)) return inputs.length ? `Inputs: ${inputs.map(i => line(i.slot, i.job, i.output)).join('; ')}` : '';
  return Object.keys(inputs).length ? `Inputs: ${Object.entries(inputs).map(([k, v]) => `${k} ${Array.isArray(v) ? v.join(', ') : v}`).join('; ')}` : '';
}
function countsText(c) {
  const parts = Object.entries(c || {}).filter(([k, v]) => k !== 'outputs' && v !== null && v !== undefined).map(([k, v]) => `${COUNT_LABEL[k] || k} ${v}`);
  if (c && c.outputs && typeof c.outputs === 'object') parts.push(...Object.entries(c.outputs).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => `output ${k} ${v}`));
  return parts.length ? `Counts: ${parts.join(', ')}` : '';
}
function fscText(f) {
  if (!f || typeof f !== 'object' || !Object.keys(f).length) return '';
  const one = (k, v) => (v && typeof v === 'object' ? `${k}: ${line(ang(v.at05) && `0.5 at ${ang(v.at05)}`, ang(v.at0143) && `0.143 at ${ang(v.at0143)}`) || '-'}` : `${k} ${v}`);
  return `FSC: ${Object.entries(f).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => one(k === 'noMask' ? 'no mask' : k, v)).join('; ')}`;
}

// cryoem 0.1.104's `stats`: what cryoSPARC records about a job's exposures, classes or maps.
const q = (o, f) => (o ? ['min', 'p25', 'median', 'p75', 'p90', 'max', 'mean'].filter(k => o[k] !== undefined && o[k] !== null).map(k => `${k === 'p25' ? '25 %' : k === 'p75' ? '75 %' : k === 'p90' ? '90 %' : k} ${f(o[k])}`).join(', ') : '');
function statsText(s) {
  if (!s || typeof s !== 'object') return '';
  const n = (v, d = 2) => num(v, d);
  if (s.kind === 'ctf') {
    return [`Exposure statistics (from cryoSPARC's histograms, so quantiles are approximate): ${s.exposures ?? '?'} exposures${s.incomplete ? `, ${s.incomplete} incomplete` : ''}`,
      s.ctfFitToA && `CTF fit resolution: ${q(s.ctfFitToA, v => `${n(v, 1)} Å`)}`,
      s.defocusUm && `Defocus: ${q(s.defocusUm, v => `${n(v, 2)} µm`)}`,
      s.astigmatismA && s.astigmatismA.median !== undefined && `Astigmatism: median ${n(s.astigmatismA.median, 0)} Å`,
      s.iceThicknessRel && `Relative ice thickness: ${q(s.iceThicknessRel, v => n(v, 2))}`,
      line(s.accelKv && `${s.accelKv} kV`, s.csMm && `Cs ${s.csMm} mm`, s.ampContrast && `amplitude contrast ${s.ampContrast}`)].filter(Boolean).join('\n');
  }
  if (s.kind === 'motion') {
    const m = s.totalMotion || {};
    return [`Motion statistics: ${s.exposures ?? '?'} exposures${s.incomplete ? `, ${s.incomplete} incomplete` : ''}${s.movieFormat ? `, ${s.movieFormat}` : ''}${Array.isArray(s.movieShape) ? ` ${s.movieShape.join(' x ')}` : ''}${s.pixelSizeA ? `, movie pixel ${s.pixelSizeA} Å` : ''}`,
      (s.problems || []).length ? `Not in the record: ${s.problems.join('; ')}` : '',
      s.outputPixelA ? `Output micrographs: micrograph pixel ${s.outputPixelA} A${Array.isArray(s.outputShape) ? `, ${s.outputShape.join(' x ')} px` : ''}${s.fcropFactor !== undefined && s.fcropFactor !== null ? `, Fourier crop factor ${s.fcropFactor}` : ''} (from the job's output)` : '',
      m.reliable === false ? `Total motion: not usable (${m.why || 'implausible values in the record'})`
        : m.px && `Total motion (approximate, from histograms): ${q(m.px, v => `${n(v, 1)} px`)}${m.A ? `; ${q(m.A, v => `${n(v, 1)} Å`)}` : ''}`].filter(Boolean).join('\n');
  }
  if (s.kind === 'curation') {
    const th = s.thresholds && Object.entries(s.thresholds);
    return [`Curation: ${s.accepted ?? '?'} accepted, ${s.rejected ?? '?'} rejected${s.manuallyRejected ? ` (${s.manuallyRejected} by hand)` : ''}`,
      th && th.length ? `Thresholds: ${th.map(([k, v]) => `${k} ${v && v.value !== undefined ? v.value : '?'} (removed ${v && v.count !== undefined ? v.count : '?'})`).join('; ')}` : '',
      Array.isArray(s.fields) && s.fields.length ? `Per-exposure values: ${s.fields.map(f => `${f.title || f.name}: median ${n(f.median)}, ${n(f.min)} to ${n(f.max)}`).join('; ')}` : ''].filter(Boolean).join('\n');
  }
  if (s.kind === 'refinement') {
    const c = s.curves || {};
    const curve = (k, l) => (c[k] && (c[k].at0143A || c[k].at05A) ? `${l} ${c[k].at0143A ? `${n(c[k].at0143A)} Å (0.143)` : ''}${c[k].at05A ? `, ${n(c[k].at05A)} Å (0.5)` : ''}` : '');
    return [line(s.gsfscA && `GSFSC resolution ${n(s.gsfscA, 4)} Å`, s.symmetry && `symmetry ${s.symmetry}`, s.particlesUsed && `${s.particlesUsed} particles${s.particlesRejected ? ` (${s.particlesRejected} rejected)` : ''}`),
      line(s.boxPixels && `map box ${s.boxPixels} px`, s.pixelSizeA && `map pixel ${s.pixelSizeA} Å`, s.boxPixels && s.pixelSizeA && `field of view ${Math.round(s.boxPixels * s.pixelSizeA * 10) / 10} Å`, s.pixelSizeA && `Nyquist ${Math.round(2 * s.pixelSizeA * 1000) / 1000} Å`, s.particlePixelA && `particle pixel ${s.particlePixelA} Å`, s.inputParticlesJob && `particles from ${s.inputParticlesJob}`),
      (s.problems || []).length ? `Not in the record: ${s.problems.join('; ')}` : '',
      ['noMask', 'sphericalMask', 'looseMask', 'tightMask', 'corrected'].some(k => c[k]) ? `FSC: ${[curve('noMask', 'no mask'), curve('sphericalMask', 'spherical'), curve('looseMask', 'loose'), curve('tightMask', 'tight'), curve('corrected', 'corrected')].filter(Boolean).join('; ')}` : '',
      line(s.guinierB !== undefined && s.guinierB !== null ? `Guinier B-factor ${n(s.guinierB, 1)} Å²` : null, s.cfar !== undefined && s.cfar !== null ? `cFAR ${n(s.cfar, 2)} (orientation: below about 0.5 suggests anisotropy)` : s.cfar === null ? 'cFAR not recorded (cryoSPARC before 5.0)' : null),
      Array.isArray(s.maskOutputs) && s.maskOutputs.length ? `Mask outputs: ${s.maskOutputs.join(', ')}` : ''].filter(Boolean).join('\n');
  }
  if (s.kind === 'extract') {
    return [`Extraction: box ${s.boxPixels ?? '?'} px, Fourier crop ${s.cropPixels || 'none'}${s.particles ? `, ${s.particles} particles` : ''}`,
      line(s.micrographPixelA && `micrograph pixel ${s.micrographPixelA} A (input micrographs)`, s.particlePixelA && `particle pixel ${s.particlePixelA} A (from the job's output)`, Array.isArray(s.particleShape) && `particle box ${s.particleShape.join(' x ')} px`, s.boxPixels && s.micrographPixelA && `field of view ${Math.round(s.boxPixels * s.micrographPixelA * 10) / 10} A`, s.particlePixelA && `Nyquist ${Math.round(2 * s.particlePixelA * 1000) / 1000} A`),
      (s.problems || []).length ? `Not in the record: ${s.problems.join('; ')}` : ''].filter(Boolean).join('\n');
  }
  if (s.kind === 'class2d') {
    return line(`2D: ${s.classes ?? '?'} classes`, s.particles && `${s.particles} particles`, s.particlesRejected && `${s.particlesRejected} rejected`, s.meanClassEss && `mean class ESS ${n(s.meanClassEss, 2)}`, s.boxPixels && `box ${s.boxPixels} px`, s.pixelSizeA && `${s.pixelSizeA} Å/px`) + ' (per-class numbers only after a Select 2D)';
  }
  return '';
}

// For a refinement: the Extract job its particles come from (same particle pixel and box), with its box and Fourier
// crop, so whether the particles were cropped is a fact from the records, not a guess from the map pixel.
async function extractionOf(ctx, p, j, r) {
  const s = r && r.stats;
  if (!s || s.kind !== 'refinement' || !s.boxPixels) return '';
  const det = await call(ctx, 'GET', `/external/cryosparc/projects/${p}/jobs/${j}/details`);
  if (!det.workspace) return '';
  const list = await call(ctx, 'GET', `/external/cryosparc/projects/${p}/workspaces/${det.workspace}/jobs`);
  const ex = (list.jobs || []).filter(x => /extract/i.test(`${x.type} ${x.title}`) && String(x.status || '').toLowerCase() === 'completed').slice(-4);
  const got = await Promise.all(ex.map(x => call(ctx, 'GET', `/external/cryosparc/projects/${p}/jobs/${x.uid}/results`).then(d => ({ uid: x.uid, s: (d.results || d).stats })).catch(() => null)));
  const pix = s.particlePixelA || s.pixelSizeA;
  const m = got.filter(g => g && g.s && g.s.kind === 'extract'
    && (g.s.cropPixels || g.s.boxPixels) === s.boxPixels && (!pix || !g.s.particlePixelA || Math.abs(g.s.particlePixelA - pix) < 0.002)).pop();
  if (!m) return '';
  const e = m.s;
  return e.cropPixels && e.cropPixels < e.boxPixels
    ? `\nParticles: extracted in ${m.uid} with box ${e.boxPixels} px${e.micrographPixelA ? ` at ${e.micrographPixelA} Å` : ''} and a Fourier crop to ${e.cropPixels} px${e.particlePixelA ? ` (${e.particlePixelA} Å)` : ''}: this refinement's particles ARE Fourier-cropped.`
    : `\nParticles: extracted in ${m.uid} with box ${e.boxPixels} px and no Fourier crop.`;
}

function resultsText(r) {
  const c = r.counts || {};
  const f = r.fsc || {};
  const lr = r.localResolution || null;
  const lines = [
    `${r.uid || '?'} · ${r.type || '?'}${r.title ? ` · ${r.title}` : ''} · ${r.status || '?'}${r.error ? ` · error: ${r.error}` : ''}`,
    line(r.createdAt && `made ${formatDateTime(r.createdAt)}`, r.endedAt && `ended ${formatDateTime(r.endedAt)}`),
    inputsText(r.inputs),
    countsText(c),
    r.resolutionA !== undefined && r.resolutionA !== null ? `Resolution (GSFSC 0.143): ${ang(r.resolutionA)}` : '',
    fscText(f),
    r.bFactor !== undefined && r.bFactor !== null ? `B-factor (Guinier): ${num(r.bFactor, 1)} Å²` : '',
    lr && lr.medianA !== undefined && lr.medianA !== null ? `Local resolution: ${line(ang(lr.minA) && `min ${ang(lr.minA)}`, ang(lr.p25A) && `25 % ${ang(lr.p25A)}`, ang(lr.medianA) && `median ${ang(lr.medianA)}`, ang(lr.p75A) && `75 % ${ang(lr.p75A)}`, ang(lr.maxA) && `max ${ang(lr.maxA)}`)}` : '',
    r.classCount !== undefined && r.classCount !== null ? `2D classes: ${r.classCount}${Array.isArray(r.classes2d) && r.classes2d.length ? '' : ' (cryoSPARC gives per-class numbers only after a Select 2D: the person looks at the classes in cryoSPARC and names the ones to keep)'}` : '',
    Array.isArray(r.classes2d) && r.classes2d.length ? `2D classes (number · particles · resolution · kept), largest first:\n${list([...r.classes2d].sort((a, b) => (b.particles || 0) - (a.particles || 0)), k => line(`class ${k.number}`, k.particles !== undefined && k.particles !== null && `${k.particles} particles`, ang(k.resolutionA), k.kept === true ? 'kept' : k.kept === false ? 'not kept' : null), 200)}` : '',
    statsText(r.stats),
    r.link ? `Workspace page in cryoSPARC: ${r.link}` : ''
  ];
  return lines.filter(Boolean).join('\n');
}

const JOB_TOOLS = [
  {
    ...ro,
    key: 'cryosparc_job_types',
    name: 'cryoSPARC jobs: what the AI may run',
    what: 'Lists the cryoSPARC job types the AI may prepare and start for the person (the approved list), their inputs and settings with the allowed ranges, and how many AI jobs the person has running.',
    example: 'Which cryoSPARC jobs can you run for me?',
    sees: 'The CryoEM module\'s list, and this person\'s own AI jobs count.',
    definition: {
      name: 'cryosparc_job_types',
      description: 'The cryoSPARC job types you may prepare with cryosparc_job_plan (the approved list), with their inputs, settings, allowed ranges and defaults, and how many AI jobs this person has queued or running (and the limit).',
      parameters: { type: 'object', properties: {} }
    },
    labelFor: () => 'cryoSPARC job types',
    run: async (args, ctx) => {
      const d = await call(ctx, 'GET', '/external/cryosparc/job-types');
      const types = Array.isArray(d.types) ? d.types : Object.entries(d.types || {}).map(([key, t]) => ({ key, ...t }));
      const inputText = i => (typeof i === 'object' ? `${i.key || i.name}${i.optional ? ' (optional)' : ''}${Array.isArray(i.from) && i.from.length ? ` from ${i.from.join('/')}` : ''}` : i);
      const paramText = (x) => {
        if (typeof x !== 'object') return String(x);
        const range = x.min !== undefined || x.max !== undefined ? ` ${x.min ?? ''}-${x.max ?? ''}` : '';
        return `${x.name} (${x.kind || '?'}${range}${x.even ? ', even' : ''}${x.required ? ', required' : ''}${x.default !== undefined ? `, default ${x.default}` : ''})`;
      };
      const settingsName = n => Object.keys(SETTING_KEYS).find(k => SETTING_KEYS[k] === n) || n;
      return [
        `cryoSPARC job types the AI may run${d.aiJobs ? ` (your AI jobs queued or running: ${d.aiJobs.active ?? '?'} of ${d.aiJobs.limit ?? '?'})` : ''}:`,
        d.cannotQueueWhy ? `This person cannot queue jobs: ${d.cannotQueueWhy}` : '',
        list(types, t => line(t.type || t.key, t.label || (JOB_TYPES[t.type || t.key] || {}).label, t.cryosparcType && `(${t.cryosparcType})`,
          t.inputs && `inputs: ${(Array.isArray(t.inputs) ? t.inputs : Object.keys(t.inputs)).map(inputText).join(', ')}`,
          Array.isArray(t.params) ? (t.params.length ? `settings: ${t.params.map(x => paramText({ ...x, name: settingsName(x.name) })).join('; ')}` : 'settings: none')
            : t.params && Object.keys(t.params).length ? `settings: ${JSON.stringify(t.params)}` : 'settings: none'), 40)
      ].filter(Boolean).join('\n');
    }
  },
  {
    key: 'cryosparc_job_plan',
    kind: 'service',
    risk: 'checks only (makes nothing)',
    status: 'done',
    name: 'cryoSPARC job: prepare (plan)',
    what: 'Has the CryoEM module check one job of the approved list (blob picker, extract, 2D classes, select 2D, ab initio, non-uniform refinement, CTF refinement, local resolution) in an existing workspace, and keep it as a plan. Nothing is made; the person confirms with a click.',
    example: 'Pick particles of 100 to 140 Å on J12 in P12 W3.',
    sees: 'Only workspaces the person can write to, and completed jobs in them.',
    definition: {
      name: 'cryosparc_job_plan',
      description: 'Prepares ONE cryoSPARC job of the approved list in an existing workspace, from completed jobs of that workspace: the CryoEM module checks it and keeps it as a plan; NOTHING is made yet. '
        + 'Only what this tool returns is a plan: never describe a plan to the person, or ask them to confirm one, without calling this tool first. '
        + 'When the person asked for the job, it is queued at once (no confirmation is asked): call this as soon as they ask, then tell them what was queued (job, lane) from the result. '
        + `Types: ${Object.entries(JOB_TYPES).map(([k, t]) => `${k} = ${t.label} (inputs ${t.inputs.join(' + ')}; settings ${t.settings})`).join('; ')}.`,
      parameters: {
        type: 'object',
        properties: {
          project: { type: 'string', description: 'Project uid, e.g. P12' },
          workspace: { type: 'string', description: 'Workspace uid, e.g. W3 (an existing workspace)' },
          type: { type: 'string', enum: Object.keys(JOB_TYPES), description: 'The job type (approved list only)' },
          inputs: {
            type: 'object',
            description: 'Completed jobs of the same workspace that give the inputs, as job uids (e.g. {"exposures": "J12"})',
            properties: { exposures: { type: 'string' }, particles: { type: 'string' }, classes: { type: 'string', description: 'The 2D classification job (for select2d)' }, volume: { type: 'string' }, mask: { type: 'string' } }
          },
          settings: {
            type: 'object',
            description: 'Only the settings of this type',
            properties: {
              min_diameter_A: { type: 'number' }, max_diameter_A: { type: 'number' }, box_px: { type: 'integer' }, fourier_crop_px: { type: 'integer' },
              classes: { type: 'integer', description: 'Number of 2D classes' }, mask_diameter_A: { type: 'number' },
              keep: { type: 'array', items: { type: 'integer' }, description: 'Class numbers to keep (select2d): the person\'s choice' },
              ctf_refine: { type: 'boolean', description: 'Non-uniform refinement with its CTF refinement on' }
            }
          },
          title: { type: 'string', description: 'Job title (optional)' },
          carry_on: { type: 'boolean', description: `${CARRY_ON_PARAM} Only for class2d and select2d.` }
        },
        required: ['project', 'workspace', 'type', 'inputs']
      }
    },
    labelFor: a => `Prepare cryoSPARC ${(JOB_TYPES[a.type] || {}).label || a.type} in ${a.project} ${a.workspace}`,
    maxResultChars: 6000,
    run: async (args, ctx) => {
      forget();
      // A plan only when the person asked for a job or said yes to one, never inside an assessment or a diagnosis.
      if (ctx.history && !instructionOf(ctx)) throw new Error('NOT PLANNED: the person has not asked for a job. Do not plan or offer it: answer what they asked, and say in one sentence which job would come next (they can say "run it").');
      const p = String(args.project || '').trim().toUpperCase();
      const w = String(args.workspace || '').trim().toUpperCase();
      if (!UID_RE.test(p)) throw new Error('give the project as P<number>, e.g. P12');
      if (!WUID_RE.test(w)) throw new Error('give the workspace as W<number>, e.g. W3');
      const type = String(args.type || '');
      const t = JOB_TYPES[type];
      if (!t) throw new Error(`this job type is not on the approved list: ${Object.keys(JOB_TYPES).join(', ')}`);
      const given = args.inputs && typeof args.inputs === 'object' ? args.inputs : {};
      const inputs = {};
      for (const name of t.inputs) {
        const j = String(given[name] || '').trim().toUpperCase();
        if (!JUID_RE.test(j)) throw new Error(`${t.label} needs ${t.inputs.join(' and ')}: give ${name} as the uid of a completed job in ${p} ${w} (e.g. J12)`);
        inputs[name] = j;
      }
      for (const name of t.optional || []) {
        if (!given[name]) continue;
        const j = String(given[name]).trim().toUpperCase();
        if (!JUID_RE.test(j)) throw new Error(`give ${name} as a job uid, e.g. J12`);
        inputs[name] = j;
      }
      for (const name of Object.keys(given)) if (!t.inputs.includes(name) && !(t.optional || []).includes(name)) throw new Error(`${t.label} takes no ${name} input`);
      const params = jobSettings(type, args.settings);
      if (args.carry_on === true && !['class2d', 'select2d'].includes(type)) throw new Error('carry_on: only a 2D Classification or a Select 2D can start a run that carries on by itself');
      // 2D: the classes, batch and iterations follow the particle count (classesFor; the user's request, 13/12/2026), and a
      // carry-on run on a big particle set starts with a random subset to tune on, then runs the full set.
      let twoD = null;
      if (type === 'class2d') {
        twoD = await twoDSettings(ctx, p, inputs.particles, params, args.carry_on === true);
        Object.assign(params, twoD.params);
      }
      // Select 2D: the classes chosen with cryosparc_2d_classes carry their reasons into cryoSPARC.
      const why = type === 'select2d' ? keepWhy(ctx, p, inputs.classes, params.keep) : null;
      const body = twoD && twoD.subset
        ? { type: 'subset', inputs: { particles: inputs.particles }, params: { count: twoD.subset.count } }
        : { type, inputs, params, ...(args.title ? { title: String(args.title).slice(0, 120) } : {}), ...(why ? { why } : {}) };
      const d = await call(ctx, 'POST', `/external/cryosparc/projects/${p}/workspaces/${w}/job-plans`, { body });
      if (!d.planId) throw new Error(`the CryoEM module did not make a plan${(d.problems || []).length ? `: ${d.problems.join('; ')}` : ''}`);
      plans.set(String(d.planId), { kind: 'job', type, userId: ctx.userId, chatId: ctx.chatId, at: Date.now(), used: false, carryOn: args.carry_on === true, project: p, workspace: w,
        ...(twoD && twoD.runPlan ? { runPlan: twoD.runPlan, diameter: twoD.diameter } : {}) });
      const queued = ctx.history ? await queueNow(ctx, String(d.planId), 'job') : 'NOT QUEUED: no chat to take the instruction from.';
      return [
        `PLAN ${d.planId} (checked by the CryoEM module): ${t.label} in ${p} ${w}`,
        jobPlanText(d.summary),
        args.carry_on === true ? CARRY_ON_TEXT : '',
        twoD && twoD.note ? twoD.note : '',
        (d.problems || []).length ? `Problems: ${d.problems.join('; ')}` : '',
        '',
        queued,
        'Tell the person in a few lines what was queued (job, lane, settings) or why not, with the link exactly as given. Ask nothing.'
      ].filter(x => x !== '').join('\n');
    }
  },
  {
    key: 'cryosparc_job_start',
    kind: 'service',
    risk: 'queues jobs in cryoSPARC',
    status: 'done',
    name: 'cryoSPARC job: start a plan',
    what: 'Starts a job plan in cryoSPARC through the CryoEM module when the person asked for the job in the chat (cryosparc_job_plan already does this at once). The AI module records the person\'s instruction, and the CryoEM module checks that record itself before it starts the job.',
    example: 'Run a 2D classification on J164 in P95 W2.',
    sees: 'Starts only a plan of this person in this chat, at their own request.',
    definition: {
      name: 'cryosparc_job_start',
      description: 'Starts a plan made by cryosparc_job_plan that is not queued yet (for example after a refused start). Allowed when the person asked for the job in this chat. '
        + 'Afterwards tell them it was queued and that cryosparc_job_results shows its results when it is done.',
      parameters: { type: 'object', properties: { plan: { type: 'string', description: 'The plan id' } }, required: ['plan'] }
    },
    labelFor: a => `Start cryoSPARC job plan ${a.plan}`,
    run: async (args, ctx) => {
      forget();
      const id = String(args.plan || '').trim();
      const p = plans.get(id);
      if (!p || p.kind !== 'job' || p.userId !== ctx.userId || p.chatId !== ctx.chatId) throw new Error('there is no such job plan in this chat (plans last 15 minutes and are lost when the AI restarts): make the plan again');
      if (p.used) throw new Error('this plan was already started; do not start it again');
      if (Date.now() - p.at > PLAN_MS) throw new Error('this plan is older than 15 minutes: make it again');
      const instr = instructionOf(ctx, `job:${p.type || ''}`);
      if (!instr) throw new Error('NOT STARTED: no request of the person in this chat is waiting for this job (none, or it was already queued). Say so in one sentence; they can say "run it".');
      return startJobPlan(ctx, id, p, instr);
    }
  },
  {
    ...ro,
    key: 'cryosparc_my_jobs',
    name: 'cryoSPARC: my failed, queued and running jobs',
    what: 'Lists the person\'s recent cryoSPARC jobs that failed, are queued or are running, in one call, through the CryoEM module, with the person\'s own rights.',
    example: 'My job has been queued for hours',
    sees: 'Only projects the CryoEM module shows this person.',
    definition: {
      name: 'cryosparc_my_jobs',
      description: 'The person\'s recent cryoSPARC jobs that failed, were killed, are queued, waiting or running (project, workspace, job, type, status, queue message, error), newest first, in ONE call. '
        + 'Use it when a problem is described without a project or job; never list projects and workspaces one by one for this.',
      parameters: { type: 'object', properties: { status: { type: 'string', enum: ['problems', 'failed', 'queued', 'running'], description: 'Which jobs (default problems = failed, killed, queued, waiting and running)' } } }
    },
    labelFor: () => 'cryoSPARC: my recent problem jobs',
    run: async (args, ctx) => {
      const want = { failed: ['failed', 'killed'], queued: ['queued', 'launched', 'waiting'], running: ['started', 'running'] }[args.status]
        || ['failed', 'killed', 'queued', 'launched', 'waiting', 'started', 'running'];
      const fmt = j => line(`${j.project || '?'} ${j.workspace || ''} ${j.uid}`.replace(/\s+/g, ' '), j.type, j.title, j.status, j.lane && `lane ${j.lane}`, j.queueMessage, j.error && String(j.error).slice(0, 300), j.madeBy === 'ai_chat' ? 'made by the AI chat for you' : '', j.queuedAt && `queued ${formatDateTime(j.queuedAt)}`, j.createdAt && `made ${formatDateTime(j.createdAt)}`, j.endedAt && `ended ${formatDateTime(j.endedAt)}`);
      const time = (v) => { const t = typeof v === 'number' ? v : v ? new Date(v).getTime() : NaN; return Number.isFinite(t) ? t : 0; };
      const newest = (a, b) => time(b.endedAt || b.createdAt) - time(a.endedAt || a.createdAt);
      try {
        const d = await call(ctx, 'GET', '/external/cryosparc/my-jobs', { params: { status: want.join(','), limit: 20 } });
        const rows = (d.jobs || []).filter(j => want.includes(String(j.status || '').toLowerCase())).sort(newest);
        return `Your recent cryoSPARC jobs (${want.join(', ')}): ${d.total ?? rows.length}${(d.total ?? 0) > rows.length ? ` (the newest ${rows.length} shown)` : ''}\n${list(rows, fmt, 20)}${(d.problems || []).length ? `\nNot available: ${d.problems.join('; ')}` : ''}\nRead the likely one with cryosparc_job_details. If none is the job asked about, answer anyway: the usual causes and fixes from the pages you read; ask for the project and job only if no list here can contain it.`;
      } catch (err) {
        if (err.status !== 404 && !/does not have this yet|no route/.test(err.message)) throw err;
      }
      // The CryoEM module has no my-jobs route yet: the backend looks through the newest workspaces of the projects
      // the person may see (server side, in parallel), instead of the model listing them one by one.
      const pr = await call(ctx, 'GET', '/external/cryosparc/projects');
      const projects = (pr.projects || []).slice(0, 40);
      const ws = (await Promise.all(projects.map(p => call(ctx, 'GET', `/external/cryosparc/projects/${p.uid}/workspaces`)
        .then(d => (d.workspaces || []).map(w => ({ project: p.uid, uid: w.uid, at: String(w.updatedAt || w.createdAt || '') }))).catch(() => [])))).flat()
        .sort((a, b) => time(b.at) - time(a.at)).slice(0, 30);
      const rows = [];
      for (let i = 0; i < ws.length; i += 8) {
        const got = await Promise.all(ws.slice(i, i + 8).map(w => call(ctx, 'GET', `/external/cryosparc/projects/${w.project}/workspaces/${w.uid}/jobs`)
          .then(d => (d.jobs || []).map(j => ({ ...j, project: w.project, workspace: w.uid }))).catch(() => [])));
        rows.push(...got.flat().filter(j => want.includes(String(j.status || '').toLowerCase())));
      }
      const seen = new Set();
      const uniq = rows.filter(j => { const k = `${j.project} ${j.uid}`; if (seen.has(k)) return false; seen.add(k); return true; }).sort(newest);
      return `Recent cryoSPARC jobs (${want.join(', ')}) in the newest ${ws.length} workspaces of the projects you may see `
        + `(not only jobs you made): ${uniq.length}\n${list(uniq, fmt, 20)}\nRead the likely one with cryosparc_job_details. If none is the job asked about, answer anyway: the usual causes and fixes from the pages you read; ask for the project and job only if no list here can contain it.`;
    }
  },
  {
    ...ro,
    key: 'cryoem_methods_facts',
    name: 'Cryo-EM experiment: facts for the methods',
    what: 'Reads the recorded facts of one cryo-EM experiment (facility, samples and their grid preparation, data collection of each dataset, its final cryoSPARC job) for the Materials and methods text, through the CryoEM module, with the person\'s own rights.',
    example: 'Write the materials and methods for experiment 12',
    sees: 'Only what the CryoEM module shows this person: a sample of a project they may not see comes with its name and grid preparation only.',
    definition: {
      name: 'cryoem_methods_facts',
      description: 'The recorded facts of a cryo-EM experiment for Materials and methods: facility (name, acknowledgement wording), samples taken forward with grid preparation, '
        + 'each dataset\'s data collection values and kind (single particle, tomography), and its final cryoSPARC job. Each fact says its value, unit, source and whether it is '
        + 'recorded, entered by hand or MISSING. Read it first; never write a value it does not give.',
      parameters: { type: 'object', properties: {
        experiment: { type: 'string', description: 'The experiment id, e.g. 12' },
        line: { type: 'string', description: 'Only this sample line of the experiment (optional)' }
      }, required: ['experiment'] }
    },
    labelFor: () => 'Cryo-EM: experiment facts',
    run: async (args, ctx) => {
      const id = String(args.experiment || '').trim();
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error('give the experiment id, e.g. 12');
      const lineId = args.line === undefined || args.line === null ? '' : String(args.line).trim();
      if (lineId && !/^[A-Za-z0-9_-]{1,64}$/.test(lineId)) throw new Error('give the line id as letters and digits');
      const d = await call(ctx, 'GET', `/external/experiments/${encodeURIComponent(id)}/methods-facts`, { params: lineId ? { line: lineId } : {} });
      return methodsFactsText(d);
    }
  },
  {
    ...ro,
    key: 'cryosparc_job_chain',
    name: 'cryoSPARC: the chain of jobs behind a map',
    what: 'Reads every job from the import to a final cryoSPARC job, in order, with each job\'s type, key settings (defaults included), counts and cryoSPARC version, and the motion-correction details, through the CryoEM module, with the person\'s own rights.',
    example: 'Which jobs and settings led to J52 in P12?',
    sees: 'Only the final job of a dataset of an experiment the person may see.',
    definition: {
      name: 'cryosparc_job_chain',
      description: 'The chain of cryoSPARC jobs from the import to a final job (the final job named in cryoem_methods_facts), in order: type, title, cryoSPARC version, '
        + 'key settings (defaults marked), micrograph and particle counts, inputs; and the motion-correction details (dose weighting, EER fractions, gain). For the processing part of Materials and methods.',
      parameters: { type: 'object', properties: {
        project: { type: 'string', description: 'Project uid, e.g. P12' },
        job: { type: 'string', description: 'The final job uid, e.g. J52' }
      }, required: ['project', 'job'] }
    },
    labelFor: args => `cryoSPARC: job chain of ${args.project || '?'} ${args.job || '?'}`,
    run: async (args, ctx) => {
      const p = String(args.project || '').trim().toUpperCase();
      const j = String(args.job || '').trim().toUpperCase();
      if (!UID_RE.test(p) || !JUID_RE.test(j)) throw new Error('give the project and the final job, e.g. P12 and J52');
      const d = await call(ctx, 'GET', `/external/cryosparc/projects/${p}/jobs/${j}/chain`);
      return jobChainText(p, j, d);
    }
  },
  {
    ...ro,
    key: 'cryosparc_job_details',
    name: 'cryoSPARC: job details and event log',
    what: 'Reads one cryoSPARC job\'s parameters (those changed from the default first), its inputs, its error message and the last lines of its event log, through the CryoEM module, with the person\'s own rights.',
    example: 'Why did J45 fail?',
    sees: 'Only projects the CryoEM module shows this person; no server paths.',
    definition: {
      name: 'cryosparc_job_details',
      description: 'One cryoSPARC job: status, error message, parameters (changed ones marked), inputs, times, lane, GPUs and the last event-log lines. Use it to diagnose a failed or poor job, then search the exact error with cryoem_search.',
      parameters: { type: 'object', properties: { project: { type: 'string', description: 'Project uid, e.g. P12' }, job: { type: 'string', description: 'Job uid, e.g. J45' }, events: { type: 'integer', description: 'How many of the last event-log lines (default 60, at most 120)' } }, required: ['project', 'job'] }
    },
    labelFor: a => `cryoSPARC job details ${[a.project, a.job].filter(Boolean).join(' ')}`,
    target: a => [a.project, a.job].filter(Boolean).join(' ').slice(0, 100),
    maxResultChars: 14000,
    run: async (args, ctx) => {
      const p = String(args.project || '').trim().toUpperCase();
      const j = String(args.job || '').trim().toUpperCase();
      if (!UID_RE.test(p) || !JUID_RE.test(j)) throw new Error('give the project and job, e.g. P12 and J45');
      const d = await call(ctx, 'GET', `/external/cryosparc/projects/${p}/jobs/${j}/details`);
      const n = Math.min(120, Math.max(5, Number(args.events) || 60));
      const params = Array.isArray(d.params) ? d.params : [];
      const changed = params.filter(x => x.changed);
      const events = (Array.isArray(d.events) ? d.events : []).slice(-n);
      const when = x => (x ? formatDateTime(x) : '');
      return [
        `cryoSPARC job ${p} ${d.uid || j}${d.workspace ? ` in workspace ${d.workspace}` : ''}: ${line(d.type, d.title, d.status, d.lane && `lane ${d.lane}`, d.gpus !== undefined && d.gpus !== null && `${d.gpus} GPU(s)`)}`,
        d.workspace ? `Use workspace ${d.workspace} for this job (and its inputs) in the other tools.` : 'The job\'s workspace is not in this record: find it with cryosparc_jobs before using a workspace.',
        line(d.queuedAt && `queued ${when(d.queuedAt)}`, d.startedAt && `started ${when(d.startedAt)}`, d.endedAt && `ended ${when(d.endedAt)}`),
        d.error ? `ERROR: ${String(d.error).slice(0, 4000)}` : '',
        Array.isArray(d.inputs) && d.inputs.length ? `Inputs: ${d.inputs.map(i => line(i.slot || i.key, i.job, i.output, i.items !== undefined && `${i.items} items`)).join('; ')}` : '',
        changed.length ? `Parameters changed from the default: ${changed.map(x => `${x.title || x.name} = ${JSON.stringify(x.value)} (default ${JSON.stringify(x.default)})`).join('; ')}` : (params.length ? 'Parameters: all at their defaults.' : ''),
        params.length > changed.length ? `Other parameters: ${params.filter(x => !x.changed).slice(0, 60).map(x => `${x.title || x.name} = ${JSON.stringify(x.value)}`).join('; ')}` : '',
        events.length ? `Event log, last ${events.length} lines:\n${events.map(e => `${when(e.at)} ${e.type && e.type !== 'text' ? `[${e.type}] ` : ''}${String(e.text || '').slice(0, 500)}`).join('\n')}` : 'Event log: none returned.',
        (d.problems || []).length ? `Not available: ${d.problems.join('; ')}` : ''
      ].filter(Boolean).join('\n');
    }
  },
  {
    ...ro,
    key: 'cryosparc_job_results',
    name: 'cryoSPARC job: results',
    what: 'Reads one cryoSPARC job\'s results through the CryoEM module: status, counts (exposures, particles), resolution (GSFSC 0.143), FSC, B-factor, 2D classes, local resolution.',
    example: 'What resolution did J95 in P12 reach?',
    sees: 'Only projects the CryoEM module shows this person.',
    definition: {
      name: 'cryosparc_job_results',
      description: 'One job\'s results: status, inputs, counts (exposures in/accepted, particles picked/extracted/selected), GSFSC 0.143 resolution and FSC summary, Guinier B-factor, 2D classes (number, particles, resolution), local resolution (min, median, max).',
      parameters: { type: 'object', properties: { project: { type: 'string', description: 'Project uid, e.g. P12' }, job: { type: 'string', description: 'Job uid, e.g. J95' } }, required: ['project', 'job'] }
    },
    labelFor: a => `cryoSPARC results of ${a.project} ${a.job}`,
    maxResultChars: 12000,
    run: async (args, ctx) => {
      const p = String(args.project || '').trim().toUpperCase();
      const j = String(args.job || '').trim().toUpperCase();
      if (!UID_RE.test(p)) throw new Error('give the project as P<number>, e.g. P12');
      if (!JUID_RE.test(j)) throw new Error('give the job as J<number>, e.g. J95');
      const d = await call(ctx, 'GET', `/external/cryosparc/projects/${p}/jobs/${j}/results`);
      const r = d.results || d;
      return `${resultsText(r)}${await extractionOf(ctx, p, j, r).catch(() => '')}`;
    }
  }
];

// Which microscope recorded a dataset or a cryoSPARC workspace's data: cryoem reads the records (EPU session and
// movie XML, a movie header, the Import Movies job's settings, the dataset record) and the facility's microscopes;
// microscope.js decides here, so the model only reports the verdict and the field it came from.
async function evidenceFor(args, ctx) {
  const params = {};
  let target;
  if (args.dataset !== undefined && args.dataset !== null && args.dataset !== '') {
    const id = Number(args.dataset);
    if (!Number.isInteger(id) || id < 1) throw new Error('give the dataset id from rawdata_datasets');
    params.dataset = id;
    target = `dataset ${id}`;
  } else {
    const p = String(args.project || '').trim().toUpperCase();
    const w = String(args.workspace || '').trim().toUpperCase();
    if (!UID_RE.test(p) || !WUID_RE.test(w)) throw new Error('give a dataset id, or a project and workspace (e.g. P12 and W3)');
    params.project = p;
    params.workspace = w;
    if (args.job) {
      const j = String(args.job).trim().toUpperCase();
      if (!JUID_RE.test(j)) throw new Error('give the job as J<number>, e.g. J1');
      params.job = j;
    }
    target = [p, w, params.job].filter(Boolean).join(' ');
  }
  const d = await call(ctx, 'GET', '/external/microscope-evidence', { params });
  return { target, d };
}


const MICROSCOPE_TOOL = {
  ...ro,
  key: 'cryoem_microscope',
  name: 'Cryo-EM: which microscope',
  what: 'Finds which of the facility\'s microscopes recorded a dataset or a cryoSPARC workspace\'s movies, from the data\'s own records (EPU XML, movie header, cryoSPARC import settings, dataset record), and says which field it used - or that it cannot tell, and why.',
  example: 'Which microscope recorded P12 W3?',
  sees: 'Only datasets and projects the CryoEM module shows this person.',
  definition: {
    name: 'cryoem_microscope',
    description: 'Which microscope recorded the data, from its own records, matched against the facility\'s microscopes. Give a dataset id (rawdata_datasets), or a cryoSPARC project and workspace (and job, optional). '
      + 'Returns a VERDICT: confirmed (the XML names it), inferred with a confidence and the clues used (voltage, camera, EPU version, pixel size, the collection document), or cannot tell with the candidates left; contradictions; every record read; the facility\'s microscopes. The only source for naming a microscope.',
    parameters: { type: 'object', properties: {
      dataset: { type: 'integer', description: 'Dataset id (rawdata_datasets)' },
      project: { type: 'string', description: 'cryoSPARC project uid, e.g. P12' },
      workspace: { type: 'string', description: 'Workspace uid, e.g. W3' },
      job: { type: 'string', description: 'Job uid, e.g. J1 (optional: an Import Movies job, or a job that leads back to one)' }
    } }
  },
  labelFor: a => `Microscope of ${a.dataset ? `dataset ${a.dataset}` : [a.project, a.workspace, a.job].filter(Boolean).join(' ')}`,
  target: a => (a.dataset ? `dataset ${a.dataset}` : [a.project, a.workspace, a.job].filter(Boolean).join(' ')).slice(0, 100),
  maxResultChars: 8000,
  run: async (args, ctx) => {
    const { target, d } = await evidenceFor(args, ctx);
    const microscopes = Array.isArray(d.microscopes) ? d.microscopes : [];
    const evidence = Array.isArray(d.evidence) ? d.evidence : [];
    const name = d.dataset && (d.dataset.name || d.dataset) ? ` (${d.dataset.name || d.dataset})`
      : (d.datasets || []).length ? ` (${d.datasets.map(x => x.name).join(', ')})` : '';
    const from = [
      (d.imports || []).length ? `Import Movies jobs read: ${d.imports.map(i => `${i.job}${i.datasetId ? ` (dataset ${i.datasetId})` : ' (movies in no dataset MFF lists)'}`).join(', ')}` : '',
      (d.datasets || []).length ? `Datasets read: ${d.datasets.map(x => `${x.name} (id ${x.id})`).join(', ')}` : '',
      (d.imports || []).some(i => !i.datasetId) && !(d.datasets || []).length
        ? 'The movies\' own files could not be read through this workspace (not in a dataset MFF lists, for example a renamed raw data folder): '
          + 'find the dataset by its name with rawdata_datasets (the workspace or session name) and call cryoem_microscope again with its id.' : ''
    ].filter(Boolean).join('\n');
    const out = provenance.scopeText(`${target}${name}`, microscopes, evidence, d.problems || [], provenance.assess(microscopes, evidence));
    return from ? `${out}\n${from}` : out;
  }
};
// Which camera recorded the data: the same records (cryoem's microscope-evidence route); camera.js decides.
const CAMERA_TOOL = {
  ...ro,
  key: 'cryoem_camera',
  name: 'Cryo-EM: which camera',
  what: 'Finds which camera (detector) recorded a dataset or a cryoSPARC workspace\'s movies, from the per-movie EPU XML (camera name, model, location, counting, energy filter) and the movie files (format, frames, size), and says which field it used - or that it cannot tell, and why.',
  example: 'Which camera recorded P12 W3?',
  sees: 'Only datasets and projects the CryoEM module shows this person.',
  definition: {
    name: 'cryoem_camera',
    description: 'Which camera/detector recorded the data, from its own records only (never from the microscope or the voltage). Give a dataset id (rawdata_datasets), or a cryoSPARC project and workspace (and job, optional). '
      + 'Returns a VERDICT: confirmed (the XML names it), inferred with a confidence and the clues used (frame size, format with other clues, gain file, the microscope\'s cameras, the collection document), or cannot tell with the candidates left; contradictions; the camera settings and energy filter values. The only source for naming a camera.',
    parameters: MICROSCOPE_TOOL.definition.parameters
  },
  labelFor: a => `Camera of ${a.dataset ? `dataset ${a.dataset}` : [a.project, a.workspace, a.job].filter(Boolean).join(' ')}`,
  target: MICROSCOPE_TOOL.target,
  maxResultChars: 8000,
  run: async (args, ctx) => {
    const { target, d } = await evidenceFor(args, ctx);
    const name = d.dataset && (d.dataset.name || d.dataset) ? ` (${d.dataset.name || d.dataset})`
      : (d.datasets || []).length ? ` (${d.datasets.map(x => x.name).join(', ')})` : '';
    const evidence = Array.isArray(d.evidence) ? d.evidence : [];
    const problems = (d.problems || []).filter(p => !/list of the facility's microscopes/i.test(p));
    const unread = (d.imports || []).some(i => !i.datasetId) && !(d.datasets || []).length
      ? '\nThe movies\' own files could not be read through this workspace (not in a dataset MFF lists): find the dataset by its name with rawdata_datasets and call cryoem_camera again with its id.' : '';
    const microscopes = Array.isArray(d.microscopes) ? d.microscopes : [];
    return provenance.cameraText(`${target}${name}`, evidence, problems, provenance.assess(microscopes, evidence)) + unread;
  }
};
// Box, Fourier crop, pixel, field of view and Nyquist, computed here from the job's real values (never by the model).
const even = x => Math.max(2, 2 * Math.round(x / 2));
const r2 = x => (Math.abs(x) < 1 ? Math.round(x * 1000) / 1000 : Math.round(x * 100) / 100);
// A micrograph pixel below this is taken for an upsampled (EER x2) or super-resolution pixel: never refined at.
const UPSAMPLED_BELOW = 0.45;
// Particle pixel for 2D (cleaning) and ab initio: about 2.4 A/px, as cryoEM's export (user's decision via master, 12/12/2026).
const CLEAN_PX_A = 2.4;
// One box (about 2x the diameter), Fourier crops that bin it: about 2.4 A/px or finer for 2D (cleaning) and ab initio (the same as
// cryoEM's export default), and for refinement a
// pixel whose Nyquist is about 0.55x the resolution aimed for (0.5-0.7 is sensible). No refinement at an upsampled pixel.
function boxTable(mpix, diameter, target) {
  const rows = [];
  const box = even(2 * diameter / mpix);
  const fov = Math.round(box * mpix * 10) / 10;
  const add = (crop, use) => { const px = crop ? box * mpix / crop : mpix; rows.push({ box, fov, crop, pixel: r2(px), nyquist: r2(2 * px), use }); };
  const fast = Math.max(16, 2 * Math.ceil(box * mpix / CLEAN_PX_A / 2)); // the smallest even crop giving 2.4 A/px or finer
  if (fast < box) add(fast, `2D classification (cleaning) / ab initio (about ${CLEAN_PX_A} A/px)`);
  const upsampled = mpix < UPSAMPLED_BELOW;
  if (target) {
    const want = 0.55 * target / 2; // pixel giving Nyquist = 0.55 x target
    const crop = even(box * mpix / want);
    if (crop < box - 2 && crop !== fast) add(crop, `refinement aiming at ${target} A (Nyquist ${r2(2 * box * mpix / crop)} A = ${r2(2 * box * mpix / crop / target)} x target)`);
    else if (!upsampled) add(null, `refinement aiming at ${target} A (no crop: the pixel is already coarse enough)`);
  } else if (upsampled) {
    const crop = even(box / 2); // back to the physical pixel (EER x2 / super-resolution)
    add(crop, 'refinement at the physical pixel (half the upsampled box)');
  } else {
    add(null, 'refinement (no crop)');
  }
  return { rows, box, upsampled };
}
// The export's Extract: box and crop as cryoem_box_plan gives them for 2D, or the person's own (checked as cryoEM does).
function boxForExport(args, psizeA, diameter, candidate, valueOf) {
  const eer = !!(candidate && /\.eer\b/i.test(String(candidate.pattern || candidate.key || '')));
  const up = Number(valueOf('eer_upsamp_factor')) || null;
  const mpix = eer ? (up ? psizeA / up : null) : psizeA;
  const own = k => (args[k] === undefined || args[k] === null || args[k] === '' ? null : Number(args[k]));
  let box = own('box_px');
  let crop = own('crop_px');
  for (const [k, v, lo] of [['box_px', box, 32], ['crop_px', crop, 16]]) {
    if (v !== null && !(Number.isInteger(v) && v % 2 === 0 && v >= lo && v <= 2048)) throw new Error(`${k} is a whole, even number of pixels, ${lo} to 2048`);
  }
  if (!mpix) {
    if (box === null && crop === null) return { form: null, text: 'Box and Fourier crop: EER movies with an unknown upsampling factor, so the CryoEM module sets them from the diameter (shown in the plan).' };
    return { form: { ...(box !== null ? { boxPx: box } : {}), ...(crop !== null ? { fourierCropPx: crop } : {}) }, text: `Box and Fourier crop: as the person chose (${box ?? 'default'} px, crop ${crop ?? 'default'} px).` };
  }
  const t = boxTable(mpix, diameter, null);
  const fast = t.rows.find(r => /^2D/.test(r.use));
  const fromPlan = box === null;
  if (box === null) box = t.box;
  if (crop === null) crop = fromPlan && fast ? fast.crop : box;
  if (box * mpix < diameter) throw new Error(`a box of ${box} px is ${r2(box * mpix)} Å, smaller than the largest diameter ${diameter} Å`);
  if (crop > box) throw new Error('the Fourier crop cannot be larger than the box');
  const px = box * mpix / crop;
  return {
    form: { boxPx: box, fourierCropPx: crop },
    text: `Extract (computed by MFF${fromPlan ? ', as cryoem_box_plan for 2D' : ', the person\'s values'}; copy exactly): box ${box} px (${r2(box * mpix)} Å at ${r2(mpix)} Å/px${eer ? `, EER upsampled x${up}` : ''}), `
      + `${crop < box ? `Fourier crop to ${crop} px, so particles at ${r2(px)} Å/px (Nyquist ${r2(2 * px)} Å)` : 'no Fourier crop'}. A refinement later re-extracts at a finer pixel.`
  };
}
const BOX_TOOL = {
  ...ro,
  key: 'cryoem_box_plan',
  name: 'Cryo-EM: box and Fourier crop table',
  what: 'Computes the extraction box, Fourier crop, pixel size, field of view and Nyquist for a particle, from the real micrograph pixel size of the person\'s cryoSPARC job (or a pixel size the person gives), and checks an existing extraction.',
  example: 'What box and Fourier crop for a 12 nm particle in P12 W3?',
  sees: 'Only projects the CryoEM module shows this person.',
  definition: {
    name: 'cryoem_box_plan',
    description: 'THE way to get box size, Fourier crop, pixel size after cropping, field of view and Nyquist: computed by MFF from real values. Give the project and a job of the workspace (an Extract, Patch Motion or refinement job: '
      + 'its real micrograph pixel is used), or micrograph_pixel_A when the person gives it; the particle diameter in A; optionally the resolution hoped for. '
      + 'Copy its numbers exactly; never compute box, crop, pixel or Nyquist values yourself.',
    parameters: { type: 'object', properties: {
      project: { type: 'string', description: 'Project uid, e.g. P12' },
      job: { type: 'string', description: 'An Extract, Patch Motion Correction or refinement job of that project, e.g. J6' },
      micrograph_pixel_A: { type: 'number', description: 'Only when no job: the micrograph pixel size the person gave (A)' },
      particle_diameter_A: { type: 'number', description: 'Longest particle dimension in A (e.g. 120 for 12 nm)' },
      target_resolution_A: { type: 'number', description: 'Only when the person names a resolution to aim for. With a job, the tool works it out itself from the workspace\'s best refinement.' }
    }, required: ['particle_diameter_A'] }
  },
  labelFor: a => `Box and crop table${a.job ? ` (${a.project} ${a.job})` : ''}`,
  target: a => [a.project, a.job, a.particle_diameter_A && `${a.particle_diameter_A} A`].filter(Boolean).join(' ').slice(0, 100),
  run: async (args, ctx) => {
    const d = Number(args.particle_diameter_A);
    if (!(d > 5 && d < 5000)) throw new Error('give the particle diameter in A (for example 120 for 12 nm)');
    let target = Number(args.target_resolution_A) > 0 ? Number(args.target_resolution_A) : null;
    let targetFrom = target ? 'given' : '';
    let mpix = null;
    let from = '';
    const lines = [];
    if (args.job) {
      const p = String(args.project || '').trim().toUpperCase();
      const j = String(args.job).trim().toUpperCase();
      if (!UID_RE.test(p) || !JUID_RE.test(j)) throw new Error('give the project and job, e.g. P12 and J6');
      const r = await call(ctx, 'GET', `/external/cryosparc/projects/${p}/jobs/${j}/results`);
      const st = r.stats || {};
      // The resolution aimed for: about 0.8 x the best refinement of the job's workspace (the model's guess is not used).
      try {
        const det = await call(ctx, 'GET', `/external/cryosparc/projects/${p}/jobs/${j}/details`);
        const ws = det && det.workspace;
        if (ws) {
          const list = await call(ctx, 'GET', `/external/cryosparc/projects/${p}/workspaces/${ws}/jobs`);
          const refs = (list.jobs || []).filter(x => /refine|abinit/i.test(x.type || '') && !/ctf/i.test(x.type || '') && /complete/i.test(x.status || ''));
          let best = null;
          let bestJob = null;
          for (const x of refs.slice(-12)) {
            const rr = await call(ctx, 'GET', `/external/cryosparc/projects/${p}/jobs/${x.uid}/results`).catch(() => null);
            const res = rr && (rr.resolutionA || (rr.stats && rr.stats.gsfscA));
            if (res && (!best || res < best)) { best = Number(res); bestJob = x.uid; }
          }
          if (best) { target = Math.round(0.8 * best * 100) / 100; targetFrom = `0.8 x the best refinement of ${ws}, ${bestJob} at ${Math.round(best * 100) / 100} A`; }
        }
      } catch (err) { /* no target: the table gives the physical pixel */ }
      if (st.kind === 'extract') {
        mpix = Number(st.micrographPixelA) || null;
        from = `the input micrographs of ${p} ${j} (Extract)`;
        if (st.boxPixels) {
          const crop = st.cropPixels || null;
          const px = crop ? st.boxPixels * mpix / crop : mpix;
          lines.push(`Existing extraction ${j}: box ${st.boxPixels} px (field of view ${mpix ? r2(st.boxPixels * mpix) : '?'} A)${crop ? `, Fourier crop ${crop} px` : ', no crop'}; particle pixel ${st.particlePixelA ? `${r2(st.particlePixelA)} A (from the job's output)` : `${mpix ? r2(px) : '?'} A (box x micrograph pixel / crop)`}, Nyquist ${mpix ? r2(2 * (st.particlePixelA || px)) : '?'} A.`);
          const factor = mpix ? st.boxPixels * mpix / d : null;
          const ppx = st.particlePixelA || px;
          const ratio = target ? 2 * ppx / target : null;
          const ok = factor && factor >= 1.5 && factor <= 2.6 && (!ratio || (ratio >= 0.4 && ratio <= 0.75)) && !(ppx < UPSAMPLED_BELOW);
          lines.push(`Existing extraction ${j} judged: box ${factor ? Math.round(factor * 100) / 100 : '?'} x the diameter${ratio ? `, Nyquist ${Math.round(ratio * 100) / 100} x the resolution aimed for` : ''}${ppx < UPSAMPLED_BELOW ? ', particles at an upsampled pixel' : ''}: ${ok ? 'SENSIBLE as it is (say so first; suggest changes only if there is a reason)' : 'worth changing (say why)'}.`);
          if (st.particlePixelA && mpix && Math.abs(st.particlePixelA - px) > 0.01 * px) lines.push(`Note: the job's output pixel (${st.particlePixelA} A) differs from box x pixel / crop (${r2(px)} A): use the job's own value.`);
        }
      } else if (st.kind === 'motion') {
        mpix = Number(st.outputPixelA) || null;
        from = `the output micrographs of ${p} ${j} (Patch Motion)`;
      } else if (st.kind === 'refinement') {
        lines.push(`Refinement ${j}: map box ${st.boxPixels ?? '?'} px at ${st.pixelSizeA ?? '?'} A/px (field of view ${st.boxPixels && st.pixelSizeA ? r2(st.boxPixels * st.pixelSizeA) : '?'} A, Nyquist ${st.pixelSizeA ? r2(2 * st.pixelSizeA) : '?'} A).`);
      }
      if (!mpix) {
        lines.push(`The micrograph pixel size is not in ${p} ${j}'s record${st.kind ? ` (${st.kind})` : ''}: give an Extract or Patch Motion job of the workspace, or the pixel size.`);
        if (!(Number(args.micrograph_pixel_A) > 0)) return lines.join('\n');
      }
    }
    if (!mpix && Number(args.micrograph_pixel_A) > 0) { mpix = Number(args.micrograph_pixel_A); from = 'the pixel size given'; }
    if (!mpix) throw new Error('give a job of the workspace (Extract or Patch Motion) or micrograph_pixel_A');
    const { rows, box, upsampled } = boxTable(mpix, d, target);
    lines.unshift(`Micrograph pixel: ${mpix} A (from ${from}). Particle diameter: ${d} A${target ? `; resolution aimed for: ${target} A (${targetFrom})` : ''}.`);
    if (upsampled) lines.push(`Note: ${mpix} A is an upsampled (EER x2) or super-resolution pixel; the physical pixel is ${r2(2 * mpix)} A. Never refine at ${mpix} A: the extra Nyquist is useless and a ${box} px box costs a lot of memory and time. Particles at ${r2(2 * mpix)} A or coarser are binned, not upsampled.`);
    lines.push(`Box: ${box} px (about 2 x the particle diameter; field of view ${rows[0] ? rows[0].fov : Math.round(box * mpix * 10) / 10} A). A Fourier crop bins (downsamples) the particles: pixel = box x micrograph pixel / crop, the field of view stays; Nyquist = 2 x pixel.`);
    lines.push('| box (px) | field of view (A) | Fourier crop (px) | pixel (A) | Nyquist (A) | use |');
    for (const x of rows) lines.push(`| ${x.box} | ${x.fov} | ${x.crop || 'none'} | ${x.pixel} | ${x.nyquist} | ${x.use} |`);
    lines.push('Computed by MFF: copy these numbers exactly; do not compute other box, crop, pixel or Nyquist values. '
      + 'Nyquist is the best resolution the pixel allows; a map reaches about 1.2 to 1.5 x Nyquist at best. A Fourier crop bins (downsamples): the pixel gets larger, never smaller.');
    return lines.join('\n');
  }
};
TOOLS.push(MICROSCOPE_TOOL, CAMERA_TOOL, BOX_TOOL);
TOOLS.push(...JOB_TOOLS);

// --- 2D classes judged by the AI, and the runs that carry on by themselves ---
const RUN_TOOLS = [
  {
    ...ro,
    key: 'cryosparc_2d_classes',
    risk: 'reads only (shows the class images to the AI model)',
    name: 'cryoSPARC: judge 2D classes',
    what: 'Reads the classes of a completed 2D Classification (class averages, particles and resolution per class) through the CryoEM module, shows each class image to the AI\'s vision model, and says which classes to keep and why (a real particle with clear structure, a reasonable resolution and particle count). Queues nothing.',
    example: 'Which 2D classes of J12 in P5 should I keep?',
    sees: 'Only projects the CryoEM module shows this person.',
    definition: {
      name: 'cryosparc_2d_classes',
      description: 'Judges the classes of ONE completed 2D Classification job: the vision model looks at every class average and the numbers (particles, resolution) are checked; '
        + 'returns each class with kept or dropped and the reason, and the classes to keep. Nothing is queued. To act on it, plan a select2d with keep = these classes '
        + '(cryosparc_job_plan; the reasons go with it into cryoSPARC).',
      parameters: { type: 'object', properties: { project: { type: 'string', description: 'Project uid, e.g. P12' }, job: { type: 'string', description: 'The 2D Classification job, e.g. J20' } }, required: ['project', 'job'] }
    },
    labelFor: a => `Judge the 2D classes of ${a.project} ${a.job}`,
    maxResultChars: 14000,
    run: async (args, ctx) => {
      const p = String(args.project || '').trim().toUpperCase();
      const j = String(args.job || '').trim().toUpperCase();
      if (!UID_RE.test(p)) throw new Error('give the project as P<number>, e.g. P12');
      if (!JUID_RE.test(j)) throw new Error('give the job as J<number>, e.g. J20');
      const runs = require('./cryoRuns');
      const r = await runs.judge(ctx.coreApi, ctx.userId, p, j);
      await runs.saveDecisions(ctx.coreApi.pool, ctx.userId, null, r).catch(() => {});
      const keep = r.decisions.filter(x => x.kept).map(x => x.number);
      judged.set(`${ctx.userId}:${p}:${j}`, { at: Date.now(), keep, why: runs.whyText(r) });
      return `${runs.decisionsText(r)}\nKEEP: ${keep.length ? `[${keep.join(', ')}]` : 'none'}`
        + '\nGive the person the classes kept and dropped with the reasons (short). The reasons are recorded.';
    }
  },
  {
    ...ro,
    key: 'cryosparc_runs',
    name: 'cryoSPARC: the AI\'s runs',
    what: 'Shows the runs the AI carries on by itself in cryoSPARC (started with one click): their steps, every 2D iteration with its settings, numbers and reason, the classes kept with the reasons, and whether they are running, stopped or done.',
    example: 'How is the AI run on my data going?',
    sees: 'Only this person\'s runs.',
    definition: {
      name: 'cryosparc_runs',
      description: 'The person\'s AI runs in cryoSPARC (newest first), or one run in detail: status, project, workspace, each step (export, subset, 2D Classification, Select 2D) with its job, status, kept classes and why, and each 2D iteration (stage, settings, good share, best resolution, gain, decision and reason).',
      parameters: { type: 'object', properties: { run: { type: 'string', description: 'A run id for its details; leave out for the list' } } }
    },
    labelFor: a => (a.run ? `AI run ${a.run}` : 'The AI\'s cryoSPARC runs'),
    maxResultChars: 10000,
    run: async (args, ctx) => {
      const stepLine = st => `  ${line(`${st.n}.`, st.kind, st.job, st.status, Array.isArray(st.keep) && st.keep.length && `kept ${st.keep.join(', ')}`, st.at && formatDateTime(st.at), st.why && `why: ${String(st.why).split('\n')[0].slice(0, 200)}`)}`;
      if (args.run) {
        const d = await call(ctx, 'GET', `/external/cryosparc/runs/${encodeURIComponent(String(args.run))}`);
        const r = d.run || d;
        const mine = await require('./cryoRuns').runOf(ctx.coreApi.pool, r.id || args.run).catch(() => null);
        let its = [];
        if (mine && Number(mine.user_id) === Number(ctx.userId)) {
          const q = await ctx.coreApi.pool.query('SELECT stage, iteration, job, params, metrics, gain, decision, reason FROM ai_cryo_iterations WHERE run_id = ? ORDER BY id', [mine.run_id]);
          its = (Array.isArray(q[0]) ? q[0] : q).map((x) => {
            const m = (() => { try { return JSON.parse(x.metrics || '{}'); } catch (err) { return {}; } })();
            return `  ${line(`2D ${x.stage}${x.iteration}`, x.job, `settings: ${x.params}`, Number.isFinite(m.goodShare) && `good ${Math.round(m.goodShare * 1000) / 10} % of ${m.particles}`, m.bestResolutionA && `best ${m.bestResolutionA} Å`, x.gain ? `gain: ${x.gain}` : 'no significant gain', `${x.decision}: ${String(x.reason || '').slice(0, 200)}`)}`;
          });
        }
        const lim = r.limits ? line('limits', r.limits.maxIterationsPerStage && `${r.limits.maxIterationsPerStage} iterations a stage (cryoEM)`, r.limits.maxGpuHours && `${r.limits.maxGpuHours} GPU hours (cryoEM)`, Number.isFinite(Number(r.limits.gpuHoursUsed)) && `${Math.round(Number(r.limits.gpuHoursUsed) * 10) / 10} h used`) : '';
        return [line(`Run ${r.id || args.run}`, r.status, r.project, r.workspace, r.datasetId && `dataset ${r.datasetId}`, mine && mine.note && `AI: ${mine.note}`), lim,
          ...(r.steps || []).map(stepLine), ...(its.length ? ['2D iterations:', ...its] : [])].filter(Boolean).join('\n');
      }
      const d = await call(ctx, 'GET', '/external/cryosparc/runs');
      return `AI runs:\n${list(d.runs || [], r => [line(`run ${r.id}`, r.status, r.project, r.workspace, r.datasetId && `dataset ${r.datasetId}`), ...(r.steps || []).slice(-3).map(stepLine)].join('\n'), 10)}`;
    }
  },
  {
    key: 'cryosparc_run_stop',
    kind: 'service',
    risk: 'stops an AI run (queues nothing more; running jobs go on)',
    status: 'done',
    name: 'cryoSPARC: stop an AI run',
    what: 'Stops a run the AI carries on by itself: nothing more is queued. Jobs already running in cryoSPARC are not killed.',
    example: 'Stop the AI run',
    sees: 'Only this person\'s runs.',
    definition: {
      name: 'cryosparc_run_stop',
      description: 'Stops one of the person\'s AI runs (cryosparc_runs gives the ids) when the person asks: nothing more is queued; jobs already running are not killed.',
      parameters: { type: 'object', properties: { run: { type: 'string', description: 'The run id' } }, required: ['run'] }
    },
    labelFor: a => `Stop AI run ${a.run}`,
    run: async (args, ctx) => {
      const id = String(args.run || '').trim();
      if (!id) throw new Error('give the run id (cryosparc_runs)');
      await call(ctx, 'POST', `/external/cryosparc/runs/${encodeURIComponent(id)}/stop`, { body: {} });
      await ctx.coreApi.pool.query("UPDATE ai_cryo_runs SET state = 'stopped', note = 'stopped by the person', updated_at = NOW() WHERE run_id = ? AND user_id = ?", [id, ctx.userId]).catch(() => {});
      return `STOPPED: run ${id}. Nothing more will be queued; jobs already running in cryoSPARC go on.`;
    }
  }
];
TOOLS.push(...RUN_TOOLS);

// --- Why micrographs fail CTF estimation (Patch CTF "Invalid scale value (0.0) for PSA_trim normalization") ---------
// GET /external/cryosparc/projects/:p/jobs/:j/exposure-failures[?movies=1] (CryoEM): raw numbers from the CTF job, its
// upstream motion job and, on request, the raw movies; read only, queues nothing. The thresholds are applied here.
const DIVERGED_PX = 1000;                // a rigid trajectory shift above this (px) means the alignment diverged
const nf = x => (x === null || x === undefined || x === '' || !Number.isFinite(Number(x)) ? null : Number(x));
const n0 = x => (nf(x) === null ? '?' : Math.round(nf(x)).toLocaleString('en-GB'));
const px = (x) => { const v = nf(x); if (v === null) return '?'; if (v !== 0 && Math.abs(v) < 1) return String(Number(v.toPrecision(2))); return Math.abs(v) >= 1e5 ? v.toExponential(1) : v.toFixed(Math.abs(v) < 10 ? 1 : 0); };
const pctOf = (a, b) => (b ? `${(100 * a / b).toFixed(a / b < 0.01 ? 2 : 1)} %` : '?');
const names = (list, max = 6) => (list.length > max ? `${list.slice(0, max).join(', ')} and ${list.length - max} more` : list.join(', '));
const med = (xs) => { const v = xs.map(nf).filter(x => x !== null).sort((a, b) => a - b); return v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : null; };
const range = (xs) => { const v = xs.map(nf).filter(x => x !== null); return v.length ? `${px(Math.min(...v))}-${px(Math.max(...v))}` : '?'; };

// The raw frames' signs from the mean counts per frame: a last frame much brighter than the rest (seen in some
// recordings) is left out; rise = mean of the last 10 frames over the first 10, minus 1; step = median frame-to-frame
// change of the mean.
const RISE = 0.02;
function frameSigns(m) {
  let f = (Array.isArray(m.frameMeans) ? m.frameMeans : []).map(nf).filter(x => x !== null);
  let droppedLast = false;
  if (f.length > 3) {
    const rest = med(f.slice(0, -1));
    if (rest > 0 && f[f.length - 1] > 1.3 * rest) { f = f.slice(0, -1); droppedLast = true; }
  }
  if (f.length < 4) {
    const a = nf(m.rateStart);
    const b = nf(m.rateEnd);
    return { rise: a && b !== null ? b / a - 1 : null, step: nf(m.meanStep), droppedLast };
  }
  const k = Math.min(10, Math.floor(f.length / 2));
  const mean = xs => xs.reduce((x, y) => x + y, 0) / xs.length;
  const a = mean(f.slice(0, k));
  const b = mean(f.slice(-k));
  return { rise: a > 0 ? b / a - 1 : null, step: med(f.slice(1).map((x, i) => Math.abs(x - f[i]))), droppedLast };
}

function exposureDiagnosis(d) {
  const ctf = d.ctf || null;
  const mo = d.motion || null;
  const failed = ctf && Array.isArray(ctf.failedNames) ? ctf.failedNames.map(String) : [];
  const nFailed = ctf ? (nf(ctf.failed) ?? failed.length) : 0;
  const total = ctf ? (nf(ctf.ok) ?? 0) + nFailed : nf(mo && mo.micrographs);
  const blank = mo && mo.blank && Array.isArray(mo.blank.names) ? mo.blank.names.map(String) : [];
  const nBlank = mo && mo.blank ? (nf(mo.blank.count) ?? blank.length) : null;
  const blankSet = new Set(blank);
  const failedBlank = failed.filter(x => blankSet.has(x));
  const failedNotBlank = failed.filter(x => !blankSet.has(x));
  const tr = (mo && mo.trajectories) || {};
  const listed = Array.isArray(tr.listed) ? tr.listed : [];
  const diverged = listed.filter(t => t.nonFinite || (nf(t.maxShiftPx) !== null && nf(t.maxShiftPx) > DIVERGED_PX));
  const good = tr.goodSample || null;
  const zero = Array.isArray(mo && mo.imageCheck) ? mo.imageCheck : [];
  const allZero = zero.filter(x => x.allZero);
  // only the numeric warnings of a diverging alignment; others (plotting and the like) are only counted
  const allWarn = Array.isArray(mo && mo.logWarnings) ? mo.logWarnings : [];
  const warn = allWarn.filter(w => /overflow encountered|invalid value encountered/i.test(String(w.text)));
  const pos = d.positions || {};
  const failing = list => (Array.isArray(list) ? list : []).filter(g => nf(g.failed) > 0).sort((a, b) => nf(b.failed) - nf(a.failed));
  const groups = failing(pos.groups);
  const squares = failing(pos.gridSquares);
  // a split into one group says nothing
  const clusters = [['acquisition position', groups, nf(pos.groupCount)], ['grid square', squares, nf(pos.gridSquareCount)]].filter(([, l, c]) => l.length && c !== 1);
  const movies = Array.isArray(d.movies) ? d.movies : [];
  const bad = movies.filter(m => m.bad);
  const ok = movies.filter(m => !m.bad);
  const errs = ctf && ctf.errors ? ctf.errors : null;
  const psa = errs && Array.isArray(errs.distinct) && errs.distinct.some(e => /PSA_trim|Invalid scale value/i.test(String(e.message)));

  // Cause
  let cause;
  const blankCase = (ctf ? failed.length > 0 && failedNotBlank.length === 0 : nBlank > 0);
  if (ctf && nFailed === 0 && !nBlank) cause = `No micrograph failed in ${d.uid}${errs && errs.count ? ` (but ${n0(errs.count)} errors were recorded)` : ''} and none is blank after motion correction.`;
  else if (!ctf && nBlank === 0) cause = `No blank micrograph in ${mo ? mo.uid : d.uid}: none has vmin = vmax = 0, so CTF should not fail with "Invalid scale value (0.0) for PSA_trim normalization" because of motion correction.`;
  else if (blankCase && diverged.length) cause = `Not a CTF problem: the upstream motion correction (${mo.uid}${mo.type ? `, ${mo.type}` : ''}) diverged on ${diverged.length === listed.length ? 'these' : `${diverged.length} of these`} movies. Their frames were shifted far off the image, so the motion-corrected micrograph is blank (all zeros), and ${ctf ? 'CTF estimation correctly drops it' : 'CTF estimation will fail on it ("Invalid scale value (0.0) for PSA_trim normalization")'}. The motion job still reports success: the failure is silent there.`;
  else if (blankCase) cause = `Not a CTF problem: the micrographs that fail are blank (all zeros) after motion correction (${mo ? mo.uid : '?'}), but their motion trajectories ${listed.length ? 'did not diverge' : 'could not be read'}: the movies themselves may be empty or unreadable. ${ctf ? 'CTF estimation correctly drops them.' : ''}`;
  else if (failedNotBlank.length) cause = `${failedNotBlank.length} of the ${nFailed} failing micrographs are not blank after motion correction, so ${failedBlank.length ? 'only part of the failure is' : 'this is not'} the blank-micrograph cause: ${failedNotBlank.length === nFailed ? 'they' : 'those'} have an image but too little signal for CTF estimation (look at them: empty or thick ice, carbon, a broken area, very low dose).`;
  else cause = `The failing micrographs could not be matched to the motion job's output${(d.problems || []).length ? ' (see the problems below)' : ''}.`;

  // Evidence
  const ev = [];
  if (errs) ev.push(`${d.uid}${d.type ? ` (${d.type})` : ''}: ${n0(errs.count)} errors${Array.isArray(errs.distinct) && errs.distinct.length ? `: ${errs.distinct.map(e => `"${String(e.message).slice(0, 200)}" x ${n0(e.count)}`).join('; ')}` : ''}; status ${d.status || '?'}.`);
  if (errs && nf(errs.count) > 0 && !psa) ev.push('None of these errors is "Invalid scale value (0.0) for PSA_trim normalization": read them before blaming blank micrographs.');
  if (ctf) ev.push(`${n0(nFailed)} micrographs failed (the "incomplete" output) and ${n0(ctf.ok)} are fine: ${pctOf(nFailed, total)} lost${failed.length ? ` (${names(failed)})` : ''}.`);
  if (mo && nBlank !== null) {
    ev.push(`${mo.uid}${mo.type ? ` (${mo.type})` : ''}, status ${mo.status || '?'} with ${n0(mo.errorCount)} errors: ${n0(nBlank)} of ${n0(mo.micrographs)} micrographs are blank (vmin = vmax = 0)${ctf ? (failed.length && failedNotBlank.length === 0 && nBlank === failed.length ? ', exactly the ones that failed CTF' : `; ${failedBlank.length} of the ${nFailed} failing ones are among them`) : ''}${!ctf && blank.length ? ` (${names(blank)})` : ''}. This check works before CTF runs.`);
  }
  if (zero.length) ev.push(`Motion-corrected images opened: ${allZero.length} of ${zero.length} are entirely zeros.`);
  if (listed.length) {
    ev.push(`Rigid trajectories of these micrographs: ${diverged.length} of ${listed.length} diverged (largest shift above ${DIVERGED_PX} px); their largest shifts ${listed.some(t => t.nonFinite) ? 'include infinite or not-a-number values and range ' : 'range '}${range(listed.map(t => t.maxShiftPx))} px.`
      + (good && nf(good.n) ? ` In ${n0(good.n)} random good micrographs the largest shift is ${px(good.maxShiftPx)} px (median of their largest ${px(good.medianMaxShiftPx)} px).` : ''));
  }
  if (warn.length) ev.push(`The motion job's log: ${warn.map(w => `"${String(w.text).slice(0, 160)}"${nf(w.count) > 1 ? ` x ${n0(w.count)}` : ''}`).join('; ')} (Python prints each warning once per worker process, so there are fewer of them than bad movies)${allWarn.length > warn.length ? `; ${allWarn.length - warn.length} other warning${allWarn.length - warn.length > 1 ? "s" : ""} not about the alignment left out` : ''}.`);
  for (const [label, list, count] of clusters) {
    const top = list[0];
    const sumF = list.reduce((n, g) => n + (nf(g.failed) || 0), 0);
    if (list.length === 1) ev.push(`All ${n0(top.failed)} come from one ${label}, ${top.key}: ${n0(top.failed)} of the ${n0(top.total)} movies there, none at the other ${count !== null ? n0(count - 1) : ''} ${label}s.`.replace(/ {2}/g, ' '));
    else ev.push(`By ${label}${count !== null ? ` (${n0(count)} in all)` : ''}: ${list.slice(0, 5).map(g => `${g.key} ${n0(g.failed)} of ${n0(g.total)}`).join('; ')}${sumF && nf(top.failed) / sumF >= 0.5 ? ` (most in ${top.key})` : ''}.`);
  }
  if (bad.length && ok.length) {
    const fb = bad.map(frameSigns);
    const fg = ok.map(frameSigns);
    const dropped = [...fb, ...fg].filter(x => x.droppedLast).length;
    const riseB = fb.filter(x => x.rise !== null && x.rise > RISE).length;
    const riseG = fg.filter(x => x.rise !== null && x.rise > RISE).length;
    const pc = v => (v === null ? '?' : `${v >= 0 ? '+' : ''}${(100 * v).toFixed(1)} %`);
    const atZero = list => list.filter(m => nf(m.driftPeakPx) !== null && nf(m.driftPeakPx) <= 2).length;
    ev.push(`Raw frames (binned), ${bad.length} failing vs ${ok.length} good movies${dropped ? ` (a last frame much brighter than the rest, a recording artefact, left out in ${dropped} of ${bad.length + ok.length})` : ''}: `
      + `count rate from the first to the last 10 frames ${pc(med(fb.map(x => x.rise)))} (median) in the failing ones vs ${pc(med(fg.map(x => x.rise)))} in the good ones; it rises by more than ${(100 * RISE).toFixed(0)} % in ${riseB} of ${bad.length} failing and ${riseG} of ${ok.length} good movies; `
      + `the shift between the sums of the first and the last 10 frames is ${range(bad.map(m => m.driftPeakPx))} px (peak SNR ${range(bad.map(m => m.peakSnr))}) in the failing ones, ${range(ok.map(m => m.driftPeakPx))} px (peak SNR ${range(ok.map(m => m.peakSnr))}) in the good ones (${atZero(bad)} of ${bad.length} failing and ${atZero(ok)} of ${ok.length} good peak at 0-2 px); `
      + `frame-to-frame step of the mean ${px(med(fb.map(x => x.step)))} vs ${px(med(fg.map(x => x.step)))} counts/px (median; this alone does not tell failing from good movies). `
      + 'These signs support the diagnosis; the blank images and diverged trajectories decide it.');
  }
  if ((d.problems || []).length) ev.push(`Not available: ${d.problems.join('; ')}`);

  // What to do
  const todo = [];
  if (blankCase) {
    todo.push(ctf ? `Downstream is safe: the failed micrographs stay in the "incomplete" output and go no further${total ? `; the loss is ${pctOf(nFailed, total)}` : ''}.` : 'Before CTF: these micrographs will fail CTF estimation; leaving them out loses nothing usable.');
    const hot = clusters.filter(([, l]) => nf(l[0].failed) >= 3 && nf(l[0].failed) >= 0.5 * l.reduce((n, g) => n + (nf(g.failed) || 0), 0));
    if (hot.length) todo.push(`They cluster on ${hot.map(([label, l]) => `${label} ${l[0].key}`).join(' and ')}: a collection problem at that position of the hole template or that square (for example near the hole edge, the ice or the beam changing during the exposure). Check it at the next collection.`);
    else todo.push('If many fail, check whether they cluster on one EPU acquisition position or grid square (then it is a template or position problem to fix at collection).');
    todo.push('To avoid the CTF errors, take the blank micrographs (vmax = 0 after motion correction) out before CTF: Exposure Sets Tool or Manually Curate Exposures.');
    todo.push('Re-running Patch Motion on only those exposures is optional; whether it recovers them is not known.');
    if (!movies.length && diverged.length) todo.push('To see why those movies diverged, run this check again with the raw movies (movies: true).');
  } else if (failedNotBlank.length) {
    todo.push('Look at the failing micrographs and their power spectra (Manually Curate Exposures); exclude them if they are empty, thick or carbon. The others are unaffected.');
  }
  return { cause, evidence: ev, todo, blankCase, diverged: diverged.length };
}

// CTF estimation jobs (Patch CTF, CTFFIND, GCTF), not CTF refinements.
const CTF_EST = /patch_ctf|ctffind|gctf|ctf_estimation/i;
// The jobs upstream of a job (its inputs, their inputs, ...), from their job records, up to the CTF jobs.
async function upstreamOf(ctx, p, start, max = 90) {
  const seen = new Map();
  let level = [start];
  while (level.length && seen.size < max) {
    const ask = level.filter(u => !seen.has(u)).slice(0, max - seen.size);
    const got = [];
    for (let i = 0; i < ask.length; i += 10) {
      got.push(...await Promise.all(ask.slice(i, i + 10).map(u => call(ctx, 'GET', `/external/cryosparc/projects/${p}/jobs/${u}/details`).then(d => [u, d]).catch(() => [u, null]))));
    }
    const next = new Set();
    for (const [u, d] of got) {
      seen.set(u, d);
      if (!d || CTF_EST.test(String(d.type || ''))) continue;
      for (const x of d.inputs || []) if (x && x.job && !seen.has(String(x.job))) next.add(String(x.job));
    }
    level = [...next];
  }
  return seen;
}
const failedCount = d => (d && d.ctf ? Number(d.ctf.failed) || 0 : 0) || (d && d.motion && d.motion.blank ? Number(d.motion.blank.count) || 0 : 0);
async function failedElsewhere(ctx, p, j, err) {
  const det = await call(ctx, 'GET', `/external/cryosparc/projects/${p}/jobs/${j}/details`).catch(() => null);
  const type = det && det.type ? String(det.type) : null;
  const head = `${p} ${j}${det && det.workspace ? ` (workspace ${det.workspace})` : ''} is ${type ? `a ${type} job${det.title ? ` ("${det.title}")` : ''}, from its own cryoSPARC job record` : `not a job this check reads (${err.message})`}; `
    + 'it has no micrographs of its own, so none failed in it.';
  // The CTF jobs of its own chain, then the other CTF jobs of the project.
  const up = await upstreamOf(ctx, p, j).catch(() => new Map());
  const inChain = [...up.entries()].filter(([u, d]) => u !== j && d && CTF_EST.test(String(d.type || ''))).map(([u, d]) => ({ uid: u, type: d.type, workspace: d.workspace, status: d.status, chain: true }));
  const ws = await call(ctx, 'GET', `/external/cryosparc/projects/${p}/workspaces`).then(d => d.workspaces || []).catch(() => []);
  const lists = await Promise.all(ws.slice(0, 30).map(w => call(ctx, 'GET', `/external/cryosparc/projects/${p}/workspaces/${w.uid}/jobs`).then(d => (d.jobs || []).map(x => ({ ...x, workspace: x.workspace || w.uid }))).catch(() => [])));
  const others = lists.flat().filter(x => CTF_EST.test(String(x.type || '')) && !inChain.some(c => c.uid === x.uid))
    .filter((x, i, a) => a.findIndex(y => y.uid === x.uid) === i).map(x => ({ uid: x.uid, type: x.type, workspace: x.workspace, status: x.status, chain: false }));
  const cands = [...inChain, ...others].slice(0, 8);
  const read = [];
  for (let i = 0; i < cands.length; i += 4) {
    read.push(...await Promise.all(cands.slice(i, i + 4).map(c => call(ctx, 'GET', `/external/cryosparc/projects/${p}/jobs/${c.uid}/exposure-failures`, { timeoutMs: 180000 })
      .then(d => ({ ...c, d })).catch(e => ({ ...c, why: e.message })))));
  }
  const say = c => `${c.uid}${c.workspace ? ` (${c.workspace}` : ' ('}${c.type ? `, ${c.type}` : ''}${c.status ? `, ${c.status}` : ''})`;
  const lines = [`NOT A CTF OR MOTION JOB: ${head}`];
  lines.push(inChain.length ? `CTF jobs in ${j}'s own chain (upstream): ${inChain.map(say).join('; ')}.` : `No CTF job was found upstream of ${j} in its job records.`);
  for (const c of read) lines.push(`- ${say(c)}${c.chain ? ` [upstream of ${j}]` : ' [not upstream of this job]'}: ${c.d ? `${failedCount(c.d)} failed micrographs${c.d.ctf && c.d.ctf.ok !== undefined ? `, ${c.d.ctf.ok} fine` : ''}` : `could not be read (${c.why})`}.`);
  const bad = read.filter(c => c.d && failedCount(c.d) > 0).sort((a, b) => (b.chain - a.chain) || (failedCount(b.d) - failedCount(a.d)));
  if (!bad.length) {
    lines.push(`No CTF job of ${p} that could be read has failed micrographs.`,
      `Answer: say in one sentence what ${j} is; then that no CTF job of ${p} shows failed micrographs (list what was read, and the ones that could not be read); `
      + 'then the usual causes from the skill. Do not ask which job was meant.');
    return lines.join('\n');
  }
  const top = bad[0];
  const r = exposureDiagnosis(top.d);
  lines.push(`DIAGNOSIS of ${say(top)}, the CTF job with failed micrographs${top.chain ? ` in ${j}'s own chain` : ` in ${p} (it is not upstream of ${j})`}:`,
    `CAUSE: ${r.cause}`, 'EVIDENCE:', ...r.evidence.map(x => `- ${x}`), 'WHAT TO DO:', ...r.todo.map(x => `- ${x}`),
    `Answer in this order: one sentence on what ${j} is (a ${type || 'non-CTF'} job, so not the job that failed); which job has the failed micrographs and how it relates to ${j}; `
    + 'then the cause, the evidence (numbers) and what to do for that job. Do not ask which job was meant: this is the answer.');
  if (bad.length > 1) lines.push(`Also with failed micrographs: ${bad.slice(1).map(c => `${say(c)}: ${failedCount(c.d)}`).join('; ')} (diagnose them with this tool if asked).`);
  return lines.join('\n');
}

const DIAG_TOOLS = [
  {
    ...ro,
    key: 'cryosparc_exposure_failures',
    name: 'cryoSPARC: why micrographs fail CTF',
    what: 'Finds why micrographs fail CTF estimation (for example Patch CTF\'s "Invalid scale value (0.0) for PSA_trim normalization"): reads the CTF job\'s errors and failed micrographs, the motion job before it (blank micrographs, motion trajectories, warnings in its log), where on the grid the failing movies were taken and, if asked, the raw movies. Read only, queues nothing. Also works on a motion job alone, before CTF.',
    example: 'Patch CTF J165 in P12 says "Invalid scale value (0.0) for PSA_trim normalization". Why?',
    sees: 'Only projects the CryoEM module shows this person.',
    definition: {
      name: 'cryosparc_exposure_failures',
      description: 'Diagnoses micrographs that fail CTF estimation, above all "ValueError: Invalid scale value (0.0) for PSA_trim normalization. Micrograph may have insufficient signal". '
        + 'Give a CTF job (Patch CTF, CTFFIND) or a motion job (Patch Motion, Full-frame; the check before CTF). Returns CAUSE, EVIDENCE and WHAT TO DO from: the CTF job\'s errors and failed micrographs; '
        + `blank micrographs (vmin = vmax = 0) in the motion job's output; the motion-corrected images; rigid trajectories (largest shift above ${DIVERGED_PX} px = diverged) against a sample of good ones; `
        + 'overflow / invalid-value warnings in the motion log; failures by EPU acquisition position and grid square; with movies true, the raw frames of the failing movies against good ones (slower). Read only.',
      parameters: { type: 'object', properties: {
        project: { type: 'string', description: 'Project uid, e.g. P12' },
        job: { type: 'string', description: 'The CTF job, or the motion job for the check before CTF, e.g. J165' },
        movies: { type: 'boolean', description: 'Also read the raw movies (TIFF or MRC; not EER) of the failing micrographs and of as many good ones (about half a minute, up to a few). Use it when the motion alignment diverged, to say why.' }
      }, required: ['project', 'job'] }
    },
    labelFor: a => `Why micrographs fail CTF in ${a.project} ${a.job}${a.movies ? ' (with the raw movies)' : ''}`,
    maxResultChars: 9000,
    run: async (args, ctx) => {
      const p = String(args.project || '').trim().toUpperCase();
      const j = String(args.job || '').trim().toUpperCase();
      if (!UID_RE.test(p)) throw new Error('give the project as P<number>, e.g. P12');
      if (!JUID_RE.test(j)) throw new Error('give the job as J<number>, e.g. J165');
      let d;
      try {
        d = await call(ctx, 'GET', `/external/cryosparc/projects/${p}/jobs/${j}/exposure-failures`, { ...(args.movies ? { params: { movies: 1 } } : {}), timeoutMs: args.movies ? 600000 : 180000 });
      } catch (err) {
        if (err.status !== 409) throw err;
        // Not a CTF or motion job: the backend finds the failed micrographs itself (the CTF jobs upstream of this
        // job, then the other CTF jobs of the project) and diagnoses them, instead of asking which job was meant.
        return failedElsewhere(ctx, p, j, err);
      }
      const r = exposureDiagnosis(d);
      return [`CAUSE: ${r.cause}`, 'EVIDENCE:', ...r.evidence.map(x => `- ${x}`), 'WHAT TO DO:', ...r.todo.map(x => `- ${x}`),
        'Answer in this order: the cause, the evidence (numbers), what to do. Do not call it a CTF problem when the cause above says it is not.'].join('\n');
    }
  }
];
TOOLS.push(...DIAG_TOOLS);

// --- One project and one workspace in one go (CryoEM 0.1.135) ----------------------------------
// GET /external/cryosparc/classification?project=  (datasets, people, MFF owner, validated, MFF project) and
// GET /external/cryosparc/projects/:p/workspaces/:w/summary  (every job: inputs, changed settings,
// counts, FSC, cFAR, files on disk). CryoEM decides what the person may see: a project not shared
// with them answers 404.
// Like L(), and also leaves out the false and 0 of a `cond && text` part.
const L = (...parts) => line(...parts.filter(x => x !== false && x !== 0));
const big = n => (Number.isFinite(Number(n)) ? `${Number(n).toLocaleString('en-GB')}${Number(n) >= 100000 ? ` (${(Number(n) / 1e6).toFixed(2)} M)` : ''}` : String(n));
const bytesText = b => (!Number.isFinite(Number(b)) ? '' : Number(b) >= 1e12 ? `${(Number(b) / 1e12).toFixed(1)} TB` : Number(b) >= 1e9 ? `${(Number(b) / 1e9).toFixed(1)} GB` : Number(b) >= 1e6 ? `${(Number(b) / 1e6).toFixed(0)} MB` : `${Math.round(Number(b) / 1e3)} kB`);
const shortVal = v => { const s = Array.isArray(v) ? v.join(', ') : typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v); return s.length > 40 ? `${s.slice(0, 40)}…` : s; };
const resA = (a, above, ny) => (a !== null && a !== undefined ? `${num(a)} Å` : above ? `better than Nyquist${ny ? ` ${num(ny)} Å` : ''} (the curve never drops below 0.143)` : null);
function filesText(f) {
  if (!f) return '';
  if (!f.checked) return `files not checked${f.why ? ` (${f.why})` : ''}`;
  if (!f.folder) return 'job folder GONE';
  const gone = Array.isArray(f.outputsGone) ? f.outputsGone : [];
  const pass = Array.isArray(f.passthroughGone) ? f.passthroughGone : [];
  return L(f.noResultFiles ? 'no result files (never run, or cleared)' : gone.length ? `outputs GONE: ${gone.join(', ')}` : f.outputsPresent ? 'outputs present' : 'outputs GONE',
    pass.length && !gone.length && `passthrough files GONE: ${pass.join(', ')}`,
    bytesText(f.bytes), f.mrcFiles !== undefined && `${f.mrcFiles} .mrc`, f.incomplete && 'count incomplete');
}
// A cleared Extract job keeps its outputs' records but no particle images (.mrc 0): its particles are gone.
const clearedExtract = j => Boolean(/extract/i.test(String(j.type || '')) && j.files && j.files.checked && j.files.folder && j.files.mrcFiles === 0);
const noResults = j => Boolean(j.files && j.files.checked && j.files.noResultFiles);
const done = j => /^completed$/i.test(String(j.status || ''));
// Whether a job with no result files ran once and was cleared (the user's rule): only when its own record shows a run -
// a queued, started, ended or stopped date, a completion count or outputs it had (CryoEM 0.1.170) - never from its
// status ("building") or from later jobs built from it. Clearing empties the dates and outputs but keeps the completion
// count, so a job with none of these never completed: never run, or failed or killed and then cleared (which leaves
// nothing either). A record without these fields (an older CryoEM) is "not recorded", never cleared.
const RUN_FIELDS = ['queuedAt', 'startedAt', 'endedAt', 'stoppedAt', 'completedAt', 'clearedAt', 'completedCount', 'outputItems', 'hadOutputs'];
function runRecordOf(j) {
  if (!RUN_FIELDS.some(k => k in j)) return 'unknown';
  const ran = ['queuedAt', 'startedAt', 'endedAt', 'stoppedAt', 'completedAt', 'clearedAt'].some(k => j[k])
    || Number(j.completedCount) > 0 || Number(j.outputItems) > 0 || j.hadOutputs === true;
  return ran ? 'cleared' : 'never';
}
// The jobs with no result files, by what their record says: { cleared, never, unknown } (Sets of job uids).
function noResultKinds(jobs) {
  const out = { cleared: new Set(), never: new Set(), unknown: new Set() };
  for (const j of jobs) if (noResults(j)) out[runRecordOf(j)].add(j.uid);
  return out;
}
const outputsGoneOf = j => { const f = j.files; return Boolean(f && f.checked && (!f.folder || !f.outputsPresent || (Array.isArray(f.outputsGone) && f.outputsGone.length) || clearedExtract(j))); };
const passGone = j => Boolean(j.files && j.files.checked && Array.isArray(j.files.passthroughGone) && j.files.passthroughGone.length);
const fscText2 = f => L(`GSFSC 0.143 loose ${resA(f.looseA, f.looseAboveToNyquist, f.nyquistA) || '-'}`, `no mask ${resA(f.noMaskA, f.noMaskAboveToNyquist, f.nyquistA) || '-'}`,
  f.nyquistA && `Nyquist ${num(f.nyquistA)} Å`, f.cfar !== null && f.cfar !== undefined && `cFAR ${num(f.cfar)}`, f.boxPx && `box ${f.boxPx} px`, f.pixelA && `${num(f.pixelA, 3)} Å/px`);
const noResultText = (j, k) => (k.cleared.has(j.uid) ? 'CLEARED (its record shows it ran; its results are gone)'
  : k.never.has(j.uid) ? 'NO RECORD THAT IT COMPLETED (never run, or failed or killed and then cleared)'
  : 'no results (whether it ever ran is not recorded)');
function summaryJobLine(j, cleared) {
  if (noResults(j)) return L(j.uid, j.type, j.title && `"${j.title}"`, j.status, noResultText(j, cleared));
  const f = j.fsc;
  // Zero counts and the single map or mask outputs of a refinement say nothing here.
  const counts = Object.entries(j.counts || {}).filter(([k, v]) => Number(v) !== 0 && !(/^(volume|mask)/.test(k) && Number(v) === 1));
  const changed = (j.params || []).filter(x => x.changed === true);
  return L(j.uid, j.type, j.title && `"${j.title}"`, j.status,
    (j.inputs || []).length && `in: ${(j.inputs || []).map(i => `${i.job}${i.output ? `.${i.output}` : ''}`).join(', ')}`,
    counts.length && `counts: ${counts.map(([k, v]) => `${k} ${big(v)}`).join(', ')}`,
    f && fscText2(f),
    done(j) && changed.length && `changed: ${changed.slice(0, 6).map(x => `${x.name}=${shortVal(x.value)}`).join('; ')}${changed.length > 6 ? ` (+${changed.length - 6} more)` : ''}`,
    clearedExtract(j) && !(j.files.outputsGone || []).length ? L('outputs GONE: particle images cleared (0 .mrc)', bytesText(j.files.bytes)) : filesText(j.files));
}
// The job lines within a budget, so the summary reaches the model whole: shortened by design, never cut.
// Steps: full lines; without changed settings; inputs as job numbers only; jobs with no results left to the
// lists above; then the earliest lines left out, named in one closing line.
const SUMMARY_BUDGET = 30000;
function jobLines(jobs, cleared, unknown, budget) {
  const head = how => `Jobs (${how}${unknown ? '; for jobs whose defaults are unknown no settings are listed: read the job\'s details' : ''}):`;
  const shortIn = j => ({ ...j, inputs: [...new Map((j.inputs || []).map(i => [i.job, { job: i.job }])).values()] });
  const bare = j => ({ ...j, params: [] });
  const tries = [
    [head('"changed" = settings changed from the default'), jobs.map(j => summaryJobLine(j, cleared))],
    [head('settings left out to keep the summary whole; read a job\'s details for them'), jobs.map(j => summaryJobLine(bare(j), cleared))],
    [head('settings left out and inputs as job numbers, to keep the summary whole'), jobs.map(j => summaryJobLine(shortIn(bare(j)), cleared))],
    [head('settings left out, inputs as job numbers; jobs with no results are only in the lists above'), jobs.filter(j => !noResults(j)).map(j => summaryJobLine(shortIn(bare(j)), cleared))]
  ];
  for (const [h, rows] of tries) {
    const text = [h, ...rows].join('\n');
    if (text.length <= budget) return text;
  }
  const [h, rows] = tries[tries.length - 1];
  const kept = [];
  let size = h.length + 200;
  for (let k = rows.length - 1; k >= 0 && size + rows[k].length + 1 <= budget; k -= 1) { kept.unshift(rows[k]); size += rows[k].length + 1; }
  const left = rows.length - kept.length;
  return [h, `(The lines of the ${left} earliest jobs with results are left out by design; their files, resolutions and particles are in the lists above. Read one with the job details tool if needed.)`, ...kept].join('\n');
}
function summaryHead(s, cleared) {
  const jobs = s.jobs || [];
  const maps = jobs.filter(j => j.fsc && Number(j.fsc.looseA) > 0);
  const best = [...maps].sort((a, b) => a.fsc.looseA - b.fsc.looseA)[0];
  const above = jobs.filter(j => j.fsc && j.fsc.looseAboveToNyquist);
  const lowCfar = jobs.filter(j => j.fsc && j.fsc.cfar !== null && j.fsc.cfar !== undefined && Number(j.fsc.cfar) < 0.5);
  const clearedJobs = jobs.filter(j => noResults(j) && cleared.cleared.has(j.uid));
  const gone = jobs.filter(j => !noResults(j) && done(j) && outputsGoneOf(j));
  const present = jobs.filter(j => done(j) && j.files && j.files.checked && !outputsGoneOf(j));
  const never = jobs.filter(j => noResults(j) && cleared.never.has(j.uid));
  const notRecorded = jobs.filter(j => noResults(j) && cleared.unknown.has(j.uid));
  const unchecked = jobs.filter(j => j.files && !j.files.checked);
  const pass = jobs.filter(j => passGone(j) && !outputsGoneOf(j));
  const ids = a => (a.length ? a.map(j => j.uid).join(', ') : 'none');
  return [
    `${jobs.length} jobs${jobs.length ? ` (${Object.entries(jobs.reduce((a, j) => ({ ...a, [j.status || '?']: (a[j.status || '?'] || 0) + 1 }), {})).map(([k, v]) => `${v} ${k}`).join(', ')})` : ''}.`,
    particlesText(jobs, best),
    best ? `Best map's own chain (traced back through its inputs; other branches did not make it): ${chainOf(jobs, best)}.` : '',
    best ? chainFilesText(jobs, best, cleared) : '',
    best ? `Best map (best loose-mask GSFSC at 0.143): ${best.uid} ${best.type}: ${fscText2(best.fsc)}.` : 'No map with a GSFSC resolution in this workspace.',
    above.length ? `No resolution at 0.143 (the loose-mask FSC stays above 0.143 up to Nyquist: the pixel size limits the map, or the mask inflates the FSC; compare the no-mask value): ${above.map(j => `${j.uid} (${fscText2(j.fsc)})`).join('; ')}.` : '',
    lowCfar.length ? `cFAR below 0.5 (orientation): ${lowCfar.map(j => `${j.uid} ${num(j.fsc.cfar)}`).join(', ')}.` : '',
    `Files: cleared (ran, results gone): ${ids(clearedJobs)}. Completed with outputs gone: ${ids(gone)}. Completed with outputs present: ${ids(present)}. No record that they completed (never run, or failed or killed and then cleared): ${ids(never)}.`
      + (notRecorded.length ? ` No results, whether they ever ran is not recorded (never call them cleared): ${ids(notRecorded)}.` : '')
      + (unchecked.length ? ` Files not checked: ${ids(unchecked)}${unchecked[0].files.why ? ` (${unchecked[0].files.why})` : ''}.` : ''),
    pass.length ? `Passthrough files gone (the job's own outputs are there, the fields carried over from its inputs are not): ${pass.map(j => `${j.uid} (${j.files.passthroughGone.join(', ')})`).join(', ')}.` : '',
    (s.problems || []).length ? `Problems: ${s.problems.join('; ')}` : ''
  ].filter(Boolean).join('\n');
}
// The best map's own chain, traced backwards from its job through its inputs (never guessed from job
// numbers or branches): at each step the input that carries the particles (else exposures or
// micrographs, else the first), with the other input jobs named in brackets.
function chainJobs(jobs, end) {
  const by = new Map(jobs.map(j => [j.uid, j]));
  const rank = o => (/particle/i.test(o || '') ? 0 : /exposure|micrograph|movie/i.test(o || '') ? 1 : 2);
  const out = [];
  let j = end;
  while (j && !out.includes(j) && out.length < 40) {
    out.unshift(j);
    const main = [...(j.inputs || []).filter(i => i.job)].sort((x, y) => rank(x.output) - rank(y.output))[0];
    j = main ? by.get(main.job) : null;
  }
  return out;
}
// The best map's chain, job by job: usable as inputs (outputs present) or not, so the answer copies a list
// and never claims a range.
function chainFilesText(jobs, best, cleared) {
  const chain = chainJobs(jobs, best);
  const gone = chain.filter(j => (noResults(j) && cleared.cleared.has(j.uid)) || (!noResults(j) && outputsGoneOf(j)));
  const usable = chain.filter(j => done(j) && j.files && j.files.checked && !noResults(j) && !outputsGoneOf(j));
  const ids = a => a.map(j => j.uid).join(', ');
  return `Best map's chain, files (copy these lists; never a range): usable as inputs (outputs present): ${usable.length ? ids(usable) : 'none'}`
    + `${gone.length ? `; outputs gone or cleared: ${ids(gone)}` : ''}.`;
}
function chainOf(jobs, end) {
  const by = new Map(jobs.map(j => [j.uid, j]));
  const rank = o => (/particle/i.test(o || '') ? 0 : /exposure|micrograph|movie/i.test(o || '') ? 1 : 2);
  const steps = [];
  const seen = new Set();
  let j = end;
  while (j && !seen.has(j.uid) && steps.length < 40) {
    seen.add(j.uid);
    const ins = (j.inputs || []).filter(i => i.job);
    const main = [...ins].sort((x, y) => rank(x.output) - rank(y.output))[0];
    const others = [...new Set(ins.filter(i => main && i.job !== main.job).map(i => i.job))];
    const n = particlesOf(j);
    steps.unshift(L(`${j.uid} ${j.type}`, n && j !== end && big(n)) + (others.length ? ` (+ ${others.join(', ')})` : ''));
    j = main ? by.get(main.job) : null;
  }
  return steps.join(' → ');
}
// The particle sets that matter: the last 2D selection, the largest refinement after it (the final particle
// set), the particles of the best map, and the last refinements, so the answer never has to add them up.
const jobNo = j => Number(String(j.uid || '').replace(/\D/g, '')) || 0;
const particlesOf = (j) => {
  const c = j.counts || {};
  const v = c.particles ?? c.particles_all_classes ?? c.particlesUsed ?? c.particles_selected;
  return Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null;
};
const isRefine = j => /refine/i.test(String(j.type || '')) && !/ctf/i.test(String(j.type || ''));
function particlesText(jobs, best) {
  const ok = jobs.filter(j => done(j) && !noResults(j)).sort((a, b) => jobNo(a) - jobNo(b));
  const sel = ok.filter(j => /select_?2d/i.test(String(j.type || '')) && j.counts && Number(j.counts.particles_selected) > 0).pop();
  const refs = ok.filter(j => isRefine(j) && particlesOf(j));
  if (!sel && !refs.length) return '';
  const after = sel ? refs.filter(j => jobNo(j) > jobNo(sel)) : refs;
  const final = [...after].sort((a, b) => particlesOf(b) - particlesOf(a) || jobNo(b) - jobNo(a))[0];
  const t = j => `${j.uid} ${j.type} ${big(particlesOf(j))}`;
  return 'Particles: ' + L(
    sel && `last 2D selection ${sel.uid} kept ${big(sel.counts.particles_selected)}`,
    final && `final particle set (largest refinement after it) ${t(final)}`,
    best && particlesOf(best) && `best map ${t(best)}`,
    refs.length && `last refinements ${refs.slice(-3).map(t).join(', ')}`) + '.';
}
// The project's folder from cryoSPARC's project list (filtered to the projects shared with this person), with
// its last two parts in words too: the output scan hides a server path for most people, not those words.
async function folderText(p, ctx) {
  const d = await call(ctx, 'GET', '/external/cryosparc/projects').catch(() => null);
  const x = d && (d.projects || []).find(y => String(y.uid).toUpperCase() === p);
  const f = x && placeOf(x.folder || x.dir || x.path || x.projectDir);
  if (!f) return null;
  const parts = String(f).split(/[\\/]+/).filter(Boolean);
  return `Folder: ${f}${parts.length > 1 ? ` (last parts: ${parts.slice(-2).join(' › ')})` : ''}`;
}

// The MFF side of a project (CryoEM 0.1.137 / 0.1.146): the owner set by hand or proposed, the
// validated mark, and the linked MFF project, read with core's membership check for this person.
const mffProjectIdOf = c => c.mffProjectId ?? (c.mffProject && c.mffProject.id) ?? null;
async function mffSide(c, ctx) {
  const api = ctx.coreApi || {};
  const out = { ownerLabel: null, project: undefined };
  const u = c.owner && c.owner.mffUsername;
  if (u) {
    const users = typeof api.listUsers === 'function' ? await api.listUsers().catch(() => []) : [];
    const x = (users || []).find(y => String(y.username).toLowerCase() === String(u).toLowerCase());
    const name = x ? [x.first_name, x.last_name].filter(Boolean).join(' ') : '';
    out.ownerLabel = name ? `${name} (${x.username})` : u;
  }
  const id = mffProjectIdOf(c);
  if (id !== null && id !== undefined && api.projects && typeof api.projects.get === 'function') {
    out.project = await api.projects.get(ctx.userId, id).catch(() => null);
  }
  return out;
}
function mffProjectText(c, m) {
  if (!('mffProjectId' in c) && !('mffProject' in c)) return ''; // CryoEM before 0.1.146
  const id = mffProjectIdOf(c);
  if (id === null || id === undefined) return 'MFF project: not linked';
  if (m.project === undefined) return `MFF project: id ${id} (its number and title cannot be read here)`;
  if (!m.project) return 'MFF project: linked to one you are not a member of (its number and title are not shown)';
  return `MFF project: ${m.project.number ?? m.project.id}${m.project.title ? ` "${m.project.title}"` : ''}${m.project.archived ? ' (archived)' : ''}`;
}
function classificationText(c, m = {}, folder = null) {
  const who = x => (x.login || x.name ? `${x.name || x.login}${x.login && x.name ? ` (${x.login})` : ''}` : 'name not available');
  const people = (c.people || []).map(x => L(who(x), x.level, x.mffUsername ? `MFF ${x.mffUsername}` : 'no MFF account matched')).join('; ');
  const owner = (c.people || []).find(x => x.level === 'owner');
  return [
    `Project ${c.uid}${c.title ? ` "${c.title}"` : ''}: ${L(c.state, c.createdAt && `made ${formatDate(c.createdAt)}`, `classification ${c.classification}`)}`,
    folder || (c.folderId !== null && c.folderId !== undefined ? `Folder: not in cryoSPARC's project list here (cryoSPARC tab folder ${c.folderId})` : 'Folder: not recorded'),
    mffProjectText(c, m),
    'owner' in c || 'validated' in c
      ? `MFF owner: ${c.owner && c.owner.mffUsername ? `${m.ownerLabel || c.owner.mffUsername} (${c.owner.how === 'set by hand' ? 'set by hand' : 'proposed, not confirmed'})` : 'not set'}; ${c.validated ? 'classification validated' : 'classification not validated yet'}`
      : (c.proposedOwner ? `Proposed MFF owner: ${c.proposedOwner.mffUsername || c.proposedOwner.login}${c.ownerWhy ? ` (${c.ownerWhy})` : ''}` : ''),
    `Owner in cryoSPARC: ${owner ? `${who(owner)}${owner.mffUsername ? ` (MFF ${owner.mffUsername})` : ''}` : 'not recorded'}`,
    people ? `People: ${people}` : '',
    `Datasets: ${(c.datasets || []).length ? c.datasets.map(d => `id ${d.id} ${d.name}${d.match === 'proposal' ? ' (proposed match)' : ''}`).join('; ') : 'none matched'}`,
    (c.imports || []).length ? `Imports: ${c.imports.map(i => L(`${i.job} (${(i.workspaces || []).join(', ')})`, i.folderName && `folder ${i.folderName}`,
      i.dataset ? `dataset ${i.dataset.id} ${i.dataset.name}` : 'no dataset', i.match, !i.dataset && (i.choices || []).length && `could be ${i.choices.map(x => `${x.id} ${x.name}`).join(' or ')}`, i.why)).join('; ')}` : ''
  ].filter(Boolean).join('\n');
}

TOOLS.push({
  ...ro,
  key: 'cryosparc_project_summary',
  name: 'cryoSPARC: project and workspace summary',
  what: 'Reads where a cryoSPARC project is (its MFF project, MFF owner and whether that is validated, people, folder, the raw data datasets it came from) and, for one workspace, every job in one go: inputs, changed settings, counts, map resolution (loose and no mask), Nyquist, cFAR and whether its files are still on disk. Through the CryoEM module, with the person\'s own rights.',
  example: 'Where is P12 and what was done in W3?',
  sees: 'Only projects cryoSPARC shares with this person (administrators and developers see all).',
  definition: {
    name: 'cryosparc_project_summary',
    description: 'One cryoSPARC project: its linked MFF project (number, title), MFF owner (set by hand or proposed) and whether the classification is validated, cryoSPARC owner and people, folder, the raw data datasets (id, name) and import jobs it came from; with a workspace, every job of it: '
      + 'type, status, inputs (job.output), settings changed from the default, counts per output, GSFSC 0.143 loose and no mask, Nyquist, cFAR, and whether its output files are still on disk. '
      + 'Starts with the best map, low cFAR and the jobs whose outputs are gone or present. Use it first for "where is P.. / what was done in W..". Reading files can take up to 2 minutes on a big workspace.',
    parameters: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Project uid, e.g. P12' },
        workspace: { type: 'string', description: 'Workspace uid, e.g. W3 (optional: without it, the project and its workspaces)' }
      },
      required: ['project']
    }
  },
  labelFor: a => `cryoSPARC summary of ${[a.project, a.workspace].filter(Boolean).join(' ')}`,
  maxResultChars: 32000,
  run: async (args, ctx) => {
    const p = String(args.project || '').trim().toUpperCase();
    if (!UID_RE.test(p)) throw new Error('give the project as P<number>, e.g. P12');
    const w = args.workspace ? String(args.workspace).trim().toUpperCase() : '';
    if (w && !WUID_RE.test(w)) throw new Error('give the workspace as W<number>, e.g. W3');
    // Only the routes CryoEM filters for this person: never /external/cryosparc/projects (every project MFF's account owns).
    const cls = await call(ctx, 'GET', '/external/cryosparc/classification', { params: { project: p } });
    const c = (cls.projects || []).find(x => String(x.uid).toUpperCase() === p);
    if (!c) return `${p}: not found, or not shared with this person in cryoSPARC.${cls.why ? ` (${cls.why})` : ''}`;
    const [m, folder] = await Promise.all([mffSide(c, ctx), folderText(p, ctx)]);
    const out = [classificationText(c, m, folder)];
    // Each dataset's size from the Raw data list; its movies and grid squares (classification or list).
    const sizes = await Promise.all((c.datasets || []).slice(0, 3).map(d => call(ctx, 'GET', '/external/rawdata/datasets', { params: { search: String(d.name || '').slice(0, 100), limit: 10 } })
      .then(r => (r.datasets || []).find(x => Number(x.id) === Number(d.id))).catch(() => null)));
    sizes.forEach((r, k) => {
      const d = c.datasets[k];
      // movies and gridSquares (CryoEM 0.1.149): from the classification first, else from the Raw data list.
      const pick = f => (d[f] !== undefined ? d[f] : r ? r[f] : undefined);
      const movies = pick('movies');
      const squares = pick('gridSquares');
      if (!r && movies === undefined) return;
      const scanned = movies !== null && squares !== null;
      out.push(`Dataset ${d.id} ${d.name}: ${L(
        movies !== undefined && movies !== null ? `${big(movies)} movies` : r && r.files !== undefined && `${big(r.files)} files (all kinds${movies === null ? '; not scanned yet, so the movies are not counted' : '; the movie count is not in the list'})`,
        squares !== undefined && squares !== null && (squares ? `${big(squares)} grid squares` : 'no GridSquare folders (not an EPU layout)'),
        !scanned && movies !== undefined && r && r.files === undefined && 'not scanned yet',
        r && bytesText(r.bytes))}`);
    });
    if (!w) {
      const d = await call(ctx, 'GET', `/external/cryosparc/projects/${p}/workspaces`);
      out.push(`Workspaces:\n${list(d.workspaces || [], x => L(x.uid, x.title, `${x.jobCount ?? x.jobs ?? '?'} jobs`, x.createdAt && `made ${formatDate(x.createdAt)}`))}`,
        'Read one workspace with this tool and its workspace uid.');
      return out.join('\n');
    }
    const s = await call(ctx, 'GET', `/external/cryosparc/projects/${p}/workspaces/${w}/summary`, { timeoutMs: 180000 });
    const jobs = s.jobs || [];
    const cleared = noResultKinds(jobs);
    // What each import job of this workspace recorded (nothing once it is cleared).
    for (const i of c.imports || []) {
      const j = jobs.find(x => x.uid === i.job);
      const counts = j && Object.entries(j.counts || {}).filter(([, v]) => Number(v) !== 0);
      if (j && i.dataset) out.push(`Import ${j.uid} of dataset ${i.dataset.id}: ${counts.length ? counts.map(([k, v]) => `${k} ${big(v)}`).join(', ') : noResults(j) ? (cleared.cleared.has(j.uid) ? 'cleared, so its movie count is no longer recorded' : cleared.never.has(j.uid) ? 'no record that it completed, so it has no movie count' : 'no results (whether it ran is not recorded)') : 'no counts recorded'}`);
    }
    const ws = s.workspace && typeof s.workspace === 'object' ? L(s.workspace.uid, s.workspace.title && `"${s.workspace.title}"`) : (s.workspace || w);
    const unknown = jobs.some(j => j.defaultsKnown === false);
    out.push('', `Workspace ${ws}: ${summaryHead(s, cleared)}`, '');
    return out.join('\n') + '\n' + jobLines(jobs, cleared, unknown, SUMMARY_BUDGET - out.join('\n').length);
  }
});


// In the system prompt when the summary tool is offered: questions about one project or workspace go to it,
// whichever cryoSPARC skill seems to fit, so the answer has the owner, counts, best map and files.
const PROMPT = 'For any question about one cryoSPARC project or workspace (where it is, who owns it, which data it came from, what was done, '
  + 'how far it got, the best map, which outputs are still on disk), call cryosparc_project_summary FIRST, with the project and the workspace if one is named, '
  + 'and build the answer from it: not from cryosparc_projects, cryosparc_jobs or rawdata_datasets. If the skill cryosparc-read-workspace is listed, load it for this '
  + 'kind of question rather than another cryoSPARC skill. Answer in this order: where (MFF project, MFF owner and whether it is validated, folder, datasets), '
  + 'what was done (exposures, picks, particles kept), best map (loose and no mask, Nyquist, cFAR), problems (low cFAR, a curve that never drops below 0.143), '
  + 'files (cleared, outputs gone, outputs present). Call a job cleared only when the summary says CLEARED (its record shows it ran): say its results are gone, never that it is stale or still building. '
  + 'For a job the summary marks NO RECORD THAT IT COMPLETED, say exactly that (never "never run", never "cleared" or "results gone"); one whose run is not recorded: say only that it has no results. Never call a job cleared from its status ("building") alone. '
  + 'Describe the best map\'s branch from the summary\'s "Best map\'s own chain" line only, never by guessing from job numbers; other branches are side branches. '
  + 'Give the particle counts the summary names (last 2D selection, final particle set, best map); never add them up yourself. '
  + 'For files, copy the summary\'s "Best map\'s chain, files" lists job by job and name the jobs whose outputs are gone; never describe the present ones as a range ("J6 to J123") or as "everything else" or "the whole chain", since gone jobs fall inside such a range. '
  + 'Never comment on the tool output itself (its length, a cut, what you will fetch next): call another tool if you need it, and answer. '
  + 'A job\'s type comes only from a tool result for that exact project and job (its job record): never from its number, from another project, from the question or from a skill. '
  + 'When the job the person names is not the kind their question is about (for example micrographs or movies failing in a Select 2D job), say what it is in one sentence, '
  + 'then find the job that fits yourself (its chain of jobs, the other jobs of that project: for failed micrographs cryosparc_exposure_failures does this) and answer about that job; '
  + 'never stop to ask which job was meant when a tool can find it.';
const SUMMARY_TOOL = 'cryosparc_project_summary';

module.exports = { classMax, twoDSettings, exposureDiagnosis, DIVERGED_PX, TOOLS, CONFIRM, plans, JOB_TYPES, pendingFor, asksForJob, instructionOf, PROMPT, SUMMARY_TOOL, call };
