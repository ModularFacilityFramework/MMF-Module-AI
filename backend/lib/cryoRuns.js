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

// One class image per vision request (with ten per request the model gave ten classes the same note and verdict,
// P93 J171, 13/12/2026), a few requests at a time.
const VISION_PARALLEL = 4;
const MIN_PARTICLES = 50;               // a class with fewer particles is never kept
const SHARE_OF_MEDIAN = 0.2;            // ... nor one below this share of the median of the particle classes
const RES_CAP_A = 25;                   // ... nor one worse than this
const RES_FACTOR = 1.5;                 // ... or than 1.5 x the best particle class (at least best + 5 Å)
const RES_MARGIN_A = 5;
// When 30 % or more of the classes sit at the best resolution (the limit of the pixel size), the best measures nothing;
// the limit is then at least 1.5 x the median particle class (P93 J171 with 100 classes, 13/12/2026: good classes at
// 10-11.7 Å were dropped by best + 5 = 9.9 Å while 30 classes sat at 4.91 Å).
const AT_LIMIT_SHARE = 0.3;
const MIN_CLARITY = 2;                  // the vision model's clarity, 0-3: 2 = clear structure; a blurred or faint class is dropped
// What the picture itself shows, measured against the job's own classes (every particle class of one job has about
// the same size): an expert drops a class whose density is far bigger than the typical class (several particles,
// an aggregate, ice), splits into two densities (particles touching, a neighbour), sits off-centre, or is smooth
// without inner detail. Calibrated on P93 J171 (50 classes) against an expert's keep/drop list.
const RELATIVE_MIN = 8;                 // the job-relative rules need at least this many class pictures
const SIZE_FACTOR = 1.34;               // density area above 1.34 x the job's median area (kept classes of J171 reached 1.31, junk 1.36 and up)
const LOBE2_MIN = 0.25;                 // a second density at least a quarter of the main one
const OFF_CENTRE = 0.06;                // the density's centre more than 6 % of the box from the middle
const SMOOTH_FACTOR = 0.8;              // inner detail below 0.8 x the job's median
const ESS_ALONE = 0.6;                  // at most 0.6 x the median: dropped on that alone (ice, carbon, an aggregate: all
                                        // 18 such classes of P93 J171 with 50 and with 100 classes were junk by eye)
const ESS_FACTOR = 0.8;                 // class ESS (cryoSPARC's ECA) at most 0.8 x the job's median: particles sit in it with
                                        // unusual certainty, a distinct object; dropped when the picture is also unusual:
const ESS_SIZE = 1.1, ESS_LOBE2 = 0.1, ESS_OFF = 0.04, ESS_SMOOTH = 0.9, WEAK_FACTOR = 0.6;
// The vision model alone is not trusted to drop a class: on P93 J171 it called ordinary particle classes noise or ice
// (their centres were clipped to white). Its "not a particle", "off-centre" or "blurred" drops a class only when the
// picture measures are also unusual (the same marks as above, or a weak density: contrast under 0.6 x the job's median),
// or when there are too few pictures to compare.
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

const JUDGE_RULES = 'You look at ONE 2D class average from cryo-EM (cryoSPARC 2D Classification), as an expert curating classes would. '
  + 'Say what it shows:\n'
  + '- particle: ONE real particle, centred, compact, with visible inner features (domains, lobes, secondary structure, symmetry), whatever its view;\n'
  + '- ice: a large smooth disc, blob or oval without inner detail, filling much of the circle; crystalline ice; a gradient;\n'
  + '- carbon: a straight or curved dark or bright line or edge, a hole edge, one side of the circle brighter than the other;\n'
  + '- aggregate: two or more particles touching (two blobs with a gap or dark band between them), a mass far bigger than one particle;\n'
  + '- noise: no shape, grainy, featureless, a nearly empty circle;\n'
  + '- unclear: something, but too faint or smeared to tell.\n'
  + 'clarity: 0 nothing; 1 blurred, smeared or faint, the outline or inner features hard to make out; 2 a distinct outline with inner features; '
  + '3 sharp with fine detail. Give 2 or 3 only when you can name a feature inside the particle. A side view (two lobes, an elongated shape) of a '
  + 'particle is still a particle, but two separate blobs side by side are an aggregate. '
  + 'centred: false when the main density sits clearly off the middle, is cut by the circle, or a second density (a neighbour) lies at the edge of the circle. '
  + 'note: at most 12 words on what you see.';

function judgeSchema() {
  return {
    type: 'object',
    properties: {
      verdict: { type: 'string', enum: VERDICTS },
      clarity: { type: 'integer', minimum: 0, maximum: 3 },
      note: { type: 'string', maxLength: 120 },
      centred: { type: 'boolean' }
    },
    required: ['verdict', 'clarity', 'note', 'centred']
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

// One vision request for one class: {verdict, clarity, note, centred}.
async function seeOne(o, c) {
  const body = {
    model: o.vllm.modelId,
    messages: [{ role: 'system', content: JUDGE_RULES }, { role: 'user', content: [{ type: 'image_url', image_url: { url: await pngUrl(c.png) } }, { type: 'text', text: `Class ${c.number}. Judge this class average. Answer with the JSON only.` }] }],
    max_tokens: 300, temperature: 0,
    structured_outputs: { json: judgeSchema() }
  };
  if ((o.model ? o.model.capabilities : []).includes('thinking')) body.chat_template_kwargs = { enable_thinking: false };
  let text = '';
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 120000);
  try {
    await vllm.streamChat(o.cfg, body, { signal: abort.signal, onDelta: (d) => { if (d.content) text += d.content; } });
  } finally { clearTimeout(timer); }
  const at = text.indexOf('</think>');
  if (at >= 0) text = text.slice(at + 8);
  const x = JSON.parse(text.trim().replace(/^```(?:json)?|```$/g, ''));
  return { verdict: VERDICTS.includes(x.verdict) ? x.verdict : 'unclear', clarity: Math.max(0, Math.min(3, Number(x.clarity) || 0)), centred: x.centred !== false, note: String(x.note || '').slice(0, 120) };
}

// --- what the picture shows, measured ------------------------------------------------------------------------
// The class average at 100 px: the background (outside the mask), the particle density (above an Otsu threshold of the
// smoothed inside), its area as a share of the inside, the second density's area as a share of the first, how far the
// main density's centre is from the middle (share of the box), and its inner detail (mid-frequency contrast over the
// density's contrast). Robust to how the picture's contrast was stretched. null when it cannot be read.
const STAT_PX = 100;
function boxBlur(a, N, r) {
  let src = a;
  for (let pass = 0; pass < 2; pass++) {
    const t = new Float64Array(N * N); const o = new Float64Array(N * N);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { let s = 0; let c = 0; for (let k = -r; k <= r; k++) { const xx = x + k; if (xx >= 0 && xx < N) { s += src[y * N + xx]; c++; } } t[y * N + x] = s / c; }
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { let s = 0; let c = 0; for (let k = -r; k <= r; k++) { const yy = y + k; if (yy >= 0 && yy < N) { s += t[yy * N + x]; c++; } } o[y * N + x] = s / c; }
    src = o;
  }
  return src;
}
async function imageStats(png) {
  try {
    const N = STAT_PX;
    const sharp = require('sharp');
    const raw = String(png).replace(/^data:image\/[a-z]+;base64,/, '');
    const data = await sharp(Buffer.from(raw, 'base64'), { limitInputPixels: 4096 * 4096 }).greyscale().resize(N, N, { fit: 'fill' }).raw().toBuffer();
    const a = Float64Array.from(data, v => v / 255);
    const c = (N - 1) / 2;
    const rad = i => Math.hypot((i % N) - c, Math.floor(i / N) - c) / N;
    const outer = []; const inner = [];
    for (let i = 0; i < N * N; i++) { const r = rad(i); if (r > 0.47) outer.push(a[i]); if (r < 0.40) inner.push(i); }
    outer.sort((x, y) => x - y);
    const bg = outer[Math.floor(outer.length / 2)];
    const s = boxBlur(a, N, 2);
    const vals = inner.map(i => s[i]);
    const sorted = [...vals].sort((x, y) => x - y);
    let cut = sorted[Math.floor(sorted.length / 2)]; let bestV = -1;
    for (let q = 5; q < 95; q++) {
      const t = sorted[Math.floor((q / 100) * sorted.length)];
      let n0 = 0; let s0 = 0; let n1 = 0; let s1 = 0;
      for (const v of vals) { if (v <= t) { n0++; s0 += v; } else { n1++; s1 += v; } }
      if (!n0 || !n1) continue;
      const v = n0 * n1 * ((s1 / n1) - (s0 / n0)) ** 2;
      if (v > bestV) { bestV = v; cut = t; }
    }
    const on = new Uint8Array(N * N);
    for (const i of inner) if (s[i] > cut) on[i] = 1;
    const lab = new Int32Array(N * N); const comps = [];
    for (const i of inner) {
      if (!on[i] || lab[i]) continue;
      const id = comps.length + 1; const st = [i]; lab[i] = id; let n = 0; let sx = 0; let sy = 0;
      while (st.length) {
        const j = st.pop(); n++; sx += j % N; sy += Math.floor(j / N);
        for (const k of [j - 1, j + 1, j - N, j + N]) if (k >= 0 && k < N * N && on[k] && !lab[k] && Math.abs((k % N) - (j % N)) <= 1) { lab[k] = id; st.push(k); }
      }
      comps.push({ id, n, x: sx / n, y: sy / n });
    }
    comps.sort((p, q) => q.n - p.n);
    if (!comps.length) return null;
    const main = comps[0];
    const b1 = boxBlur(a, N, 1); const b5 = boxBlur(a, N, 5);
    const reg = inner.filter(i => lab[i] === main.id);
    const regMean = reg.reduce((x, i) => x + s[i], 0) / reg.length;
    const det = Math.sqrt(reg.reduce((x, i) => x + (b1[i] - b5[i]) ** 2, 0) / reg.length);
    const contrast = Math.abs(regMean - bg) || 1e-3;
    const r3 = x => Math.round(x * 1000) / 1000;
    return { size: r3(main.n / inner.length), lobe2: r3(comps[1] ? comps[1].n / main.n : 0), offCentre: r3(Math.hypot(main.x - c, main.y - c) / N), detail: r3(det / contrast), contrast: r3(contrast) };
  } catch (err) {
    return null;
  }
}

const median = (xs) => {
  const v = xs.filter(x => x !== null && x !== undefined && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  return v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
};
const r2 = x => (x === null ? null : Math.round(x * 100) / 100);

// The decision rule (the user's, 13/12/2026: as an expert would): keep a class that shows ONE real particle, centred,
// clear and with inner detail, about the size of the job's typical class, with a reasonable particle count and
// resolution. Drop ice, carbon edges, aggregates, particles touching, off-centre density, smeared or noisy averages
// and classes with very few particles. Pure: classes [{number, particles, resolutionA, ess, img, vision}] ->
// {decisions: [{number, kept, reason, ...}], limits}.
function decide(classes) {
  const withImg = classes.filter(c => c.img);
  const relative = withImg.length >= RELATIVE_MIN;
  const medSize = relative ? median(withImg.map(c => c.img.size)) : null;
  const medDetail = relative ? median(withImg.map(c => c.img.detail)) : null;
  const medContrast = relative ? median(withImg.map(c => c.img.contrast)) : null;
  const esses = classes.map(c => nnum(c.ess)).filter(x => x !== null && x > 0);
  const medEss = esses.length >= RELATIVE_MIN ? median(esses) : null;
  const isParticle = c => c.vision && c.vision.verdict === 'particle' && c.vision.clarity >= MIN_CLARITY;
  const good = classes.filter(isParticle);
  const res = good.map(c => nnum(c.resolutionA)).filter(x => x !== null && x > 0);
  const best = res.length ? Math.min(...res) : null;
  const allRes = classes.map(c => nnum(c.resolutionA)).filter(x => x !== null && x > 0);
  const atBest = best === null ? 0 : allRes.filter(x => x <= best + 0.05).length;
  const atLimit = classes.length > 0 && atBest / classes.length >= AT_LIMIT_SHARE;
  const medGoodRes = res.length ? median(res) : null;
  const resLimit = best === null ? RES_CAP_A : Math.min(RES_CAP_A, Math.max(best * RES_FACTOR, best + RES_MARGIN_A, atLimit && medGoodRes !== null ? medGoodRes * RES_FACTOR : 0));
  const counts = classes.filter(c => c.vision && c.vision.verdict === 'particle').map(c => nnum(c.particles)).filter(x => x !== null);
  const medCount = median(counts);
  const minParticles = Math.max(MIN_PARTICLES, medCount === null ? 0 : Math.round(SHARE_OF_MEDIAN * medCount));
  const limits = {
    resolutionA: Math.round(resLimit * 10) / 10, bestResolutionA: best, minParticles, medianParticles: medCount,
    resolutionAtLimit: atLimit ? atBest : 0, medianResolutionA: medGoodRes,
    medianSize: r2(medSize), medianDetail: r2(medDetail), medianEss: r2(medEss)
  };
  const out = classes.map((c) => {
    const seenV = c.vision || { verdict: 'unclear', clarity: 0, note: 'not seen', centred: true };
    const g = c.img || null;
    const p = nnum(c.particles);
    const r = nnum(c.resolutionA);
    const e = nnum(c.ess);
    const nums = `${fmtInt(p)} particles, ${r === null ? 'resolution ?' : `${r.toFixed(1)} Å`}${e !== null ? `, class ESS ${e.toFixed(2)}` : ''}`;
    const seen = `vision: ${seenV.verdict}, clarity ${seenV.clarity}${seenV.centred === false ? ', off-centre' : ''}${seenV.note ? ` (${seenV.note})` : ''}`;
    const big = relative && g && medSize ? g.size / medSize : null;
    const smooth = relative && g && medDetail ? g.detail / medDetail : null;
    const weak = relative && g && medContrast ? g.contrast / medContrast : null;
    const odd = big !== null && (big > ESS_SIZE || g.lobe2 >= ESS_LOBE2 || g.offCentre >= ESS_OFF || (smooth !== null && smooth < ESS_SMOOTH) || (weak !== null && weak < WEAK_FACTOR));
    // the vision verdict counts when the measures back it (or cannot be had); otherwise the class is judged by its measures
    const visionBad = seenV.verdict !== 'particle' || seenV.clarity < MIN_CLARITY || seenV.centred === false;
    const overruled = visionBad && big !== null && !odd;
    const v = overruled ? { ...seenV, verdict: 'particle', clarity: Math.max(MIN_CLARITY, seenV.clarity), centred: true } : seenV;
    const why = [];
    if (v.verdict !== 'particle') why.push(`not a particle (${v.verdict})`);
    if (big !== null && big > SIZE_FACTOR) why.push(`density far bigger than the job's typical class (${big.toFixed(2)} x the median area): several particles, an aggregate or ice`);
    if (g && relative && g.lobe2 >= LOBE2_MIN) why.push(`two separate densities (the second ${Math.round(g.lobe2 * 100)} % of the first): particles touching or a neighbour`);
    if (v.centred === false || (g && g.offCentre > OFF_CENTRE)) why.push(`off-centre${g && g.offCentre > OFF_CENTRE ? ` (density ${Math.round(g.offCentre * 100)} % of the box from the middle)` : ''}`);
    if (v.verdict === 'particle' && v.clarity < MIN_CLARITY) why.push(v.clarity < 1 ? 'no structure seen (clarity 0 of 3)' : `blurred or faint (clarity ${v.clarity} of 3)`);
    if (smooth !== null && smooth < SMOOTH_FACTOR) why.push(`smooth, little inner detail (${smooth.toFixed(2)} x the job's median)`);
    if (e !== null && medEss !== null && e <= ESS_ALONE * medEss) why.push(`a very distinct object, as ice, carbon or an aggregate (class ESS ${e.toFixed(2)}, at most ${ESS_ALONE} x the job's median ${medEss.toFixed(2)})`);
    else if (e !== null && medEss !== null && e <= ESS_FACTOR * medEss && odd) why.push(`a distinct object (class ESS ${e.toFixed(2)}, the job's median ${medEss.toFixed(2)}) that also looks unusual`);
    if (p !== null && p < minParticles) why.push(`too few particles (${fmtInt(p)}, at least ${fmtInt(minParticles)})`);
    if (r !== null && r > resLimit) why.push(`resolution ${r.toFixed(1)} Å worse than the limit ${limits.resolutionA} Å`);
    const kept = !why.length;
    return {
      number: c.number, particles: p, resolutionA: r, ess: e, verdict: v.verdict, clarity: v.clarity, centred: v.centred !== false && !(g && g.offCentre > OFF_CENTRE), note: v.note,
      img: g, overruled, kept, short: kept ? 'kept' : why.map(w => w.replace(/ \(.*$/, '').replace(/:.*$/, '')).join('; '), reason: kept ? `kept: one centred particle with clear structure, ${nums}; ${seen}${overruled ? '; the picture measures match the job\'s typical particle class, so the vision model\'s doubt is not enough to drop it' : ''}` : `dropped: ${why.join('; ')}; ${nums}; ${seen}`
    };
  });
  return { decisions: out, limits };
}

// Reads a completed 2D Classification's classes (with their images) as the person, measures each picture, shows each
// image to the vision model (one per request), and decides. Throws (with err.code) when the classes or the vision model
// cannot be had.
async function judge(coreApi, userId, project, job) {
  const d = await cryoCall(coreApi, userId, 'GET', `/external/cryosparc/projects/${encodeURIComponent(project)}/jobs/${encodeURIComponent(job)}/classes`);
  const classes = (d.classes || []).map(c => ({ number: Number(c.number), particles: c.particles, resolutionA: c.resolutionA, ess: c.classEss === undefined ? null : c.classEss, png: c.png })).filter(c => Number.isInteger(c.number));
  if (!classes.length) throw Object.assign(new Error(`${project} ${job}: no 2D classes were returned (is it a completed 2D Classification?)`), { code: 'no_classes' });
  const { requireReady } = require('./answer');
  let o;
  try { o = await requireReady(coreApi); } catch (err) { throw Object.assign(new Error('the AI model is not ready (being changed or down)'), { code: 'model_busy', retry: true }); }
  if (!(o.model ? o.model.capabilities : []).includes('vision')) throw Object.assign(new Error(`the loaded model (${o.keyword}) cannot read images`), { code: 'no_vision', retry: true });
  const seen = new Map();
  const imgs = new Map();
  const withImage = classes.filter(c => c.png);
  for (const c of withImage) imgs.set(c.number, await imageStats(c.png));
  let next = 0;
  let failed = null;
  const worker = async () => {
    while (next < withImage.length && !failed) {
      const c = withImage[next++];
      try { seen.set(c.number, await seeOne(o, c)); } catch (err) {
        try { seen.set(c.number, await seeOne(o, c)); } catch (err2) { failed = Object.assign(new Error(`the vision model could not judge class ${c.number} (${err2.message})`), { code: 'vision_failed', retry: true }); }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(VISION_PARALLEL, withImage.length) }, worker));
  if (failed) throw failed;
  const { decisions, limits } = decide(classes.map(c => ({ ...c, img: imgs.get(c.number) || null, vision: seen.get(c.number) || (c.png ? { verdict: 'unclear', clarity: 0, note: 'the vision model gave no answer' } : { verdict: 'unclear', clarity: 0, note: 'no image' }) })));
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
      + `Limits: one centred particle with clear structure (vision model ${j.model}, one picture at a time), no density far bigger than the job's typical class (over ${SIZE_FACTOR} x the median area), no second density, not off-centre, not smooth, resolution at most ${j.limits.resolutionA} Å (best particle class ${j.limits.bestResolutionA === null ? '?' : `${j.limits.bestResolutionA.toFixed(1)} Å`}), at least ${fmtInt(j.limits.minParticles)} particles.`
      + (j.limits.resolutionAtLimit ? ` ${j.limits.resolutionAtLimit} classes are at the best resolution (the limit of the pixel size), so resolution cannot rank them: the limit is at least 1.5 x the median particle class${j.limits.medianResolutionA ? ` (${j.limits.medianResolutionA.toFixed(1)} Å)` : ''}, and the pictures decide.` : ''),
    ...(noCounts ? [`No class particle counts came from cryoEM${j.problems && j.problems.length ? `: ${j.problems.join('; ')}` : ''}.`] : []),
    ...j.decisions.map(x => `- class ${x.number}: ${x.reason}`)
  ].join('\n');
}

// The text Select 2D carries in cryoEM ("why", at most 2000 characters): the kept classes first.
function whyText(j) {
  const kept = j.decisions.filter(x => x.kept).map(x => x.number);
  const lines = j.decisions.filter(x => !x.kept).map(x => `${x.number}: ${x.short || x.reason}`);
  let out = `AI decision (${j.model}): kept ${kept.join(', ') || 'none'}. Limits ${j.limits.resolutionA} Å, ${j.limits.minParticles} particles, size ${SIZE_FACTOR} x median. Dropped:`;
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
const GAIN_KEEP_SHARE = 0.05;           // not yet adequate: significant when 5 points fewer classes would be kept ...
const GAIN_CLEAR = 2;                   // ... or 2 more clear classes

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
  const particleClasses = j.decisions.filter(x => x.verdict === 'particle');
  const clear = particleClasses.filter(x => x.clarity >= MIN_CLARITY && x.centred !== false);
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
    smallClassShare: j.decisions.length ? Math.round((small / j.decisions.length) * 1000) / 1000 : 0,
    keptClassShare: j.decisions.length ? Math.round((good.length / j.decisions.length) * 1000) / 1000 : 0,
    clearClasses: clear.length,
    clearShare: particleClasses.length ? Math.round((clear.length / particleClasses.length) * 1000) / 1000 : 0
  };
}

// Is a 2D good enough to go on from (Select 2D, the next stage)? The user's rule (13/12/2026): measure every 2D and
// never carry on from one that is not adequate; clear it and run it again with changed settings instead.
const KEEP_FIRST_MAX = 0.9;             // a first junk-removal round that would keep more classes than this sorted nothing
const MIN_CLEAR_CLASSES = 3;            // at least this many classes with a clear, centred particle
const MIN_CLEAR_SHARE = 0.5;            // ... and at least half the particle classes clear (otherwise the classes are blurred)
const BLUR_RES_A = { A: 15, B: 12 };    // the median kept class worse than this: blurred
const FEW_CLASSES = 0.5;                // fewer classes than half the rule's number for the particle count (stage A)
function adequacyOf(stage, m, { firstRound = false, classes = null } = {}) {
  const problems = [];
  if (!m.goodClasses) problems.push('no class shows a clear, centred particle that can be kept');
  else if (m.clearClasses < MIN_CLEAR_CLASSES) problems.push(`only ${m.clearClasses} class${m.clearClasses === 1 ? '' : 'es'} show${m.clearClasses === 1 ? 's' : ''} a clear, centred particle (at least ${MIN_CLEAR_CLASSES} needed)`);
  if (m.goodClasses && m.clearShare < MIN_CLEAR_SHARE) problems.push(`the classes are blurred: only ${pct(m.clearShare)} of the particle classes are clear and centred (at least ${pct(MIN_CLEAR_SHARE)} needed)`);
  if (m.medianResolutionA !== null && m.medianResolutionA > BLUR_RES_A[stage]) problems.push(`the classes are blurred: the median kept class is at ${m.medianResolutionA.toFixed(1)} Å (at most ${BLUR_RES_A[stage]} Å)`);
  if (stage === 'A' && firstRound && m.keptClassShare > KEEP_FIRST_MAX) problems.push(`the selection would keep ${m.goodClasses} of ${m.classes} classes (${pct(m.keptClassShare)}); on a first junk-removal round more than ${pct(KEEP_FIRST_MAX)} means the junk is hidden in the particle classes`);
  const rule = classesFor(m.particles);
  if (stage === 'A' && classes && m.particles && classes < FEW_CLASSES * rule) problems.push(`${classes} classes are far too few for ${fmtInt(m.particles)} particles (the rule gives ${rule})`);
  return { ok: !problems.length, problems };
}

// Is m significantly better than best? Returns the reason, or null.
function gainOf(stage, m, best) {
  if (!best) return 'first result';
  // an adequate 2D always beats one that is not (its good share may well be lower: the junk is now in classes of its own)
  if (m.adequate === true && best.adequate === false) return 'adequate now';
  if (m.adequate === false && best.adequate !== false) return null;
  const parts = [];
  if (m.adequate === false) {
    // neither is adequate: better when fewer classes would be kept (junk separated), more classes are clear, or the best class is better
    if (best.keptClassShare - m.keptClassShare >= GAIN_KEEP_SHARE) parts.push(`classes kept ${pct(best.keptClassShare)} -> ${pct(m.keptClassShare)}`);
    if (m.clearClasses - best.clearClasses >= GAIN_CLEAR) parts.push(`clear classes ${best.clearClasses} -> ${m.clearClasses}`);
    if (m.clearShare - best.clearShare >= GAIN_SHARE * 2) parts.push(`clear share ${pct(best.clearShare)} -> ${pct(m.clearShare)}`);
    if (m.bestResolutionA !== null && best.bestResolutionA !== null && best.bestResolutionA - m.bestResolutionA >= Math.max(GAIN_RES_A, GAIN_RES_SHARE * best.bestResolutionA)) parts.push(`best class ${best.bestResolutionA.toFixed(1)} -> ${m.bestResolutionA.toFixed(1)} Å`);
    return parts.length ? parts.join(', ') : null;
  }
  if (m.goodShare < best.goodShare - LOSS_SHARE) return null;
  if (m.goodShare - best.goodShare >= GAIN_SHARE) parts.push(`good share ${pct(best.goodShare)} -> ${pct(m.goodShare)}`);
  if (m.bestResolutionA !== null && best.bestResolutionA !== null && best.bestResolutionA - m.bestResolutionA >= Math.max(GAIN_RES_A, GAIN_RES_SHARE * best.bestResolutionA)) parts.push(`best class ${best.bestResolutionA.toFixed(1)} -> ${m.bestResolutionA.toFixed(1)} Å`);
  if (stage === 'B' && m.medianResolutionA !== null && best.medianResolutionA !== null && best.medianResolutionA - m.medianResolutionA >= GAIN_MEDIAN_A) parts.push(`median good class ${best.medianResolutionA.toFixed(1)} -> ${m.medianResolutionA.toFixed(1)} Å`);
  return parts.length ? parts.join(', ') : null;
}
const pct = x => `${Math.round(x * 1000) / 10} %`;
// m significantly worse than best (the reverse of a gain)
const worseThan = (m, best) => (best.adequate !== false && m.adequate === false) || best.goodShare - m.goodShare >= GAIN_SHARE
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
// When a 2D is not adequate (the user's list, 13/12/2026): more classes per the rule, a random subset first (handled
// in handle()), then the initial uncertainty and the batch. Tried in order, each once per stage, from the best settings.
const FIXES = {
  A: [
    { key: 'rule_classes', make: (p, n) => ({ params: { classes: classesFor(n), ...bigSetParams(n) }, why: `the rule gives ${classesFor(n)} classes for ${fmtInt(n)} particles: with fewer, junk and particle views share classes and the averages blur` }) },
    { key: 'more_classes', make: p => ({ params: { classes: clampN(Math.round((p.classes || 50) * 1.5), 2, CLASS_MAX) }, why: 'still too much in the particle classes: 1.5 x the classes give the junk classes of its own' }) },
    { key: 'lock_early', make: () => ({ params: { uncertaintyFactor: 1, maxAlignResolutionA: 12 }, why: 'a low initial uncertainty lets classes settle early, and aligning only to 12 Å keeps high-contrast junk out of the particle classes' }) },
    { key: 'slow_em', make: () => ({ params: { forceMax: false, onlineEmIterations: 40, batchPerClass: 200 }, why: 'without forced max over poses/shifts, with 40 online-EM iterations and 200 particles per class per batch, weak particles align better (slower)' }) },
    { key: 'bigger_batch', make: p => ({ params: { batchPerClass: Math.max(400, p.batchPerClass || 0) }, why: '400 particles per class per batch: steadier averages for blurred classes' }) }
  ],
  B: [
    { key: 'recentre', make: () => ({ params: { recentre: true, recentreBinaryMask: true }, why: 'recentring on a binary mask of each class' }) },
    { key: 'slow_em', make: () => ({ params: { forceMax: false, onlineEmIterations: 40, batchPerClass: 200 }, why: 'without forced max, with 40 online-EM iterations and 200 particles per class per batch, the particles align better (slower)' }) },
    { key: 'more_views', make: () => ({ params: { uncertaintyFactor: 6 }, why: 'a higher initial uncertainty spreads the particles over more views' }) },
    { key: 'full_iter', make: () => ({ params: { fullIterations: 3 }, why: 'more final full iterations, on all particles, sharpen the classes' }) }
  ]
};
// The change to send with an iterate: cryoEM puts it on top of the settings the job last ran with, so a setting of an
// earlier, discarded try is reset (null: cryoSPARC's default) when the target does not have it.
function changeFrom(ran, target) {
  const out = {};
  for (const k of new Set([...Object.keys(ran || {}), ...Object.keys(target || {})])) {
    const want = target[k] === undefined ? null : target[k];
    const had = ran && ran[k] !== undefined ? ran[k] : null;
    if (want !== had) out[k] = want;
  }
  return out;
}
function pickMove(list, m, base, ran, tried, cap, n, useWhen) {
  for (const mv of list) {
    if (tried.includes(mv.key) || (useWhen && !mv.when(m, base))) continue;
    const out = mv.make(base, n);
    if (out.params.classes) out.params.classes = Math.min(cap, out.params.classes);
    const target = { ...base, ...out.params };
    const change = changeFrom(ran, target);
    if (!Object.keys(change).length || Object.entries(out.params).every(([k, v]) => base[k] === v)) continue;
    return { key: mv.key, params: target, change, why: out.why };
  }
  return null;
}
function nextMove(stage, m, params, tried, cap = 200, ran = params) { return pickMove(MOVES[stage], m, params, ran, tried, cap, m.particles, true); }
function fixMove(stage, m, params, tried, cap = 200, ran = params) {
  return pickMove(FIXES[stage].filter(f => f.key !== 'rule_classes' || (params.classes || 50) < Math.min(cap, classesFor(m.particles))), m, params, ran, tried, cap, m.particles, false);
}
const paramsText = p => Object.entries(p || {}).map(([k, v]) => `${k} ${v === null ? 'default' : v}`).join(', ') || 'defaults';
const mText = m => `${m.goodClasses} of ${m.classes} classes kept (${pct(m.keptClassShare || 0)}; ${pct(m.goodShare)} of ${fmtInt(m.particles)} particles), ${m.clearClasses === undefined ? '?' : m.clearClasses} with a clear centred particle, best ${m.bestResolutionA === null ? '?' : `${m.bestResolutionA.toFixed(1)} Å`}, median kept ${m.medianResolutionA === null ? '?' : `${m.medianResolutionA.toFixed(1)} Å`}, junk ${pct(m.junkShare)}`;
// Everything tried in this run, for the chat: settings, numbers, adequate or not, gain.
function historyText(plan) {
  const h = Array.isArray(plan.history) ? plan.history : [];
  if (!h.length) return '';
  return `What was tried:\n${h.map((x, i) => `${i + 1}. Stage ${x.stage}, ${x.job}${x.onSubset ? ' (subset)' : ''}, ${paramsText(x.params)}: ${x.text}; ${x.adequate ? 'adequate' : `not adequate (${x.problems.join('; ')})`}${x.gain ? `; gain: ${x.gain}` : '; no significant gain'}${x.next ? `. Then: ${x.next}` : ''}.`).join('\n')}`;
}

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
// The particle job a 2D took its particles from (cryoEM's job details: inputs [{slot, job, output}]).
const inputParticles = async (coreApi, uid, project, job) => {
  const d = await cryoCall(coreApi, uid, 'GET', `/external/cryosparc/projects/${project}/jobs/${job}/details`).catch(() => null);
  const x = d && (d.details || d);
  const i = x && Array.isArray(x.inputs) ? x.inputs.find(y => y && y.slot === 'particles' && y.job) : null;
  return i ? String(i.job) : null;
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
  if (!Array.isArray(plan.history)) plan.history = [];
  if (run.diameter_a && !plan.diameter) plan.diameter = Number(run.diameter_a);
  if (!plan.classMax) plan.classMax = classMaxIn(await cryoCall(coreApi, uid, 'GET', '/external/cryosparc/job-types').catch(() => null));
  const cap = plan.classMax || 200;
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
    // measure the selection: how many particles it kept of the 2D it selected from
    const n = await countOf(coreApi, uid, project, s.job);
    const from = plan.selectFrom && plan.selectFrom.particles;
    const kept = n !== null && from ? ` (${fmtInt(n)} of ${fmtInt(from)} particles, ${pct(n / from)})` : n !== null ? ` (${fmtInt(n)} particles)` : '';
    if (n === 0) {
      await stopWith(coreApi, run, `**cryoSPARC run stopped:** Select 2D ${s.job} kept no particles, so nothing more was queued.\n\n${historyText(plan)}`, `select ${s.job} empty`);
      return 'stopped: empty selection';
    }
    if (plan.stage === 'A') {
      await tell(coreApi, run, `**Select 2D ${s.job} done**${kept}; stage B starts on these particles.`);
      return fromParticles(coreApi, run, plan, 'B', s.job, n);
    }
    await setRun(pool, run.run_id, { state: 'done', note: `final selection ${s.job}` });
    await doneRun(coreApi, uid, run.run_id, `final selection ${s.job}`);
    await tell(coreApi, run, `**cryoSPARC run finished:** the final particle set is Select 2D ${s.job} in ${project} ${workspace || ''}${kept}. Next would be ab initio; ask me if you want it.\n\n${historyText(plan)}`);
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
  const j = await judge(coreApi, uid, project, s.job);
  await saveDecisions(pool, uid, run.run_id, j);
  const m = measure(j);
  const ranWith = s.params && typeof s.params === 'object' ? s.params : st.params;
  // adequate? (the user's rule: never carry on from a 2D that is not)
  const adequacy = adequacyOf(stage, m, { firstRound: stage === 'A' && !plan.selectedA, classes: Number(ranWith.classes) || (s.numbers && Number(s.numbers.classes)) || m.classes });
  m.adequate = adequacy.ok;
  const gain = gainOf(stage, m, st.best);
  if (gain) { st.best = m; st.bestParams = ranWith; st.bestKeep = j.decisions.filter(x => x.kept).map(x => x.number); st.bestWhy = whyText(j); st.noGain = 0; } else st.noGain += 1;
  const entry = { stage, job: s.job, iteration: st.iteration, onSubset: !!st.onSubset, params: ranWith, text: mText(m), adequate: adequacy.ok, problems: adequacy.problems, gain };
  plan.history.push(entry);

  const info = await runInfo(coreApi, uid, run.run_id);
  if (info && info.status && info.status !== 'running') {
    await savePlan(pool, run, plan, { state: info.status === 'done' ? 'done' : 'stopped', note: `run ${info.status} in cryoEM` });
    return `run ${info.status} in cryoEM: nothing queued`;
  }
  const usedH = info && info.limits && Number.isFinite(Number(info.limits.gpuHoursUsed)) ? Number(info.limits.gpuHoursUsed) : (plan.gpuSeconds || 0) / 3600;
  const maxH = Math.min(MAX_GPU_HOURS, info && info.limits && Number(info.limits.maxGpuHours) > 0 ? Number(info.limits.maxGpuHours) : MAX_GPU_HOURS);
  // the safeguards: no significant gain twice in a row, the iteration and GPU-time limits
  let limitWhy = null;
  if (st.noGain >= NO_GAIN_STOP) limitWhy = `${NO_GAIN_STOP} iterations in a row without a significant gain`;
  else if (st.iteration >= MAX_ITER) limitWhy = `the limit of ${MAX_ITER} iterations in stage ${stage}`;
  else if (usedH >= maxH) limitWhy = `the GPU time limit (${maxH} h; ${usedH.toFixed(1)} h used)`;
  const head = `**2D stage ${stage}, iteration ${st.iteration} (${s.job}${st.onSubset ? ', subset' : ''}):** ${mText(m)}. ${adequacy.ok ? 'Adequate.' : `Not adequate: ${adequacy.problems.join('; ')}.`} ${gain ? `Better: ${gain}.` : 'No significant gain.'}`;
  const log = (decision, reason) => logIteration(pool, run, { stage, iteration: st.iteration, job: s.job, params: ranWith, metrics: m, gain, decision, reason, gpuSeconds: s.gpuSeconds });

  if (!adequacy.ok) {
    // never Select 2D or the next stage from it: clear and run again with changed settings, within the limits
    if (!limitWhy && !st.restoring) {
      if (stage === 'A' && !st.onSubset && !st.tuned && !st.tried.includes('subset_first') && m.particles > SUBSET_OVER) {
        const pj = st.particlesJob || await inputParticles(coreApi, uid, project, s.job);
        if (pj) {
          st.tried.push('subset_first'); st.closed = true;
          plan.fullParticlesJob = pj; plan.fullParticles = m.particles;
          const why = `tune on a random subset of ${fmtInt(SUBSET_COUNT)} of the ${fmtInt(m.particles)} particles of ${pj} first (fast), then run all of them with the classes the rule gives (${Math.min(cap, classesFor(m.particles))})`;
          entry.next = why;
          await log('subset', why);
          const d = await queue(coreApi, uid, run.run_id, { type: 'subset', inputs: { particles: pj }, params: { count: SUBSET_COUNT } });
          await savePlan(pool, run, plan);
          await tell(coreApi, run, `${head}\nI do not select from it. Next: ${why}. Random subset ${d.job && d.job.uid ? d.job.uid : ''} is queued.\n\n${decisionsText(j)}`);
          return 'not adequate: subset first';
        }
      }
      const fix = fixMove(stage, m, st.bestParams || ranWith, st.tried, cap, ranWith);
      if (fix) {
        st.tried.push(fix.key); st.params = fix.params;
        entry.next = `the same job again with ${paramsText(fix.change)}, because ${fix.why}`;
        await log('iterate', `not adequate (${adequacy.problems.join('; ')}); ${fix.why}`);
        await iterate(coreApi, uid, run.run_id, s.n, { params: fix.change, reason: `Stage ${stage}, iteration ${st.iteration + 1}: not adequate (${adequacy.problems.join('; ')}). Change: ${paramsText(fix.change)}, because ${fix.why}.`.slice(0, 2000), stage });
        await savePlan(pool, run, plan);
        await tell(coreApi, run, `${head}\nI do not select from it. Next: ${entry.next}.\n\n${decisionsText(j)}`);
        return `not adequate: iterate ${stage}${st.iteration + 1}`;
      }
    }
    const stopWhy = st.restoring ? 'the earlier adequate settings, run again, did not give an adequate result' : (limitWhy || 'no setting left to try');
    // an earlier iteration was adequate: run once more with its settings (then Select 2D from that)
    if (!st.restoring && st.best && st.best.adequate && st.bestParams) {
      st.restoring = true; st.params = st.bestParams;
      entry.next = `the job runs once more with the adequate settings of an earlier iteration: ${paramsText(st.bestParams)}`;
      await log('restore', stopWhy);
      await iterate(coreApi, uid, run.run_id, s.n, { params: changeFrom(ranWith, st.bestParams), reason: `Stage ${stage} ends (${stopWhy}); the job runs once more with the best settings found: ${paramsText(st.bestParams)}.`, stage });
      await savePlan(pool, run, plan);
      await tell(coreApi, run, `${head}\nStage ${stage} ends (${stopWhy}). An earlier iteration was adequate, so ${entry.next}.`);
      return `restore best ${stage}`;
    }
    st.closed = true;
    entry.next = `stopped: ${stopWhy}`;
    await log('stop', `not adequate; ${stopWhy}`);
    await savePlan(pool, run, plan);
    await stopWith(coreApi, run, `${head}\n**cryoSPARC run stopped** (${stopWhy}). No 2D of stage ${stage} became adequate, so I did not select classes or go on${stage === 'B' && plan.lastSelect ? ` (the particles of Select 2D ${plan.lastSelect} are the best set so far)` : ''}. Nothing more was queued.\n\n${historyText(plan)}\n\n${decisionsText(j)}`, `stage ${stage} not adequate: ${stopWhy}`);
    return 'stopped: not adequate';
  }

  // Adequate. Improve further while there is a significant gain and something to try (restoring: this was the
  // rerun with the best settings; tuned: the full set after tuning on a subset).
  const move = st.restoring || st.tuned ? null : nextMove(stage, st.best || m, st.bestParams || ranWith, st.tried, cap, ranWith);
  let stopWhy = null;
  if (st.restoring) stopWhy = 'the best settings are back';
  else if (st.tuned) stopWhy = 'the full set ran with the settings tuned on the subset and is adequate';
  else if (limitWhy) stopWhy = limitWhy;
  else if (!move) stopWhy = 'no setting left to try';
  await log(stopWhy ? 'stop' : 'iterate', stopWhy || (move && move.why));

  if (!stopWhy) {
    st.tried.push(move.key);
    st.params = move.params;
    entry.next = `the same job again with ${paramsText(move.change)}, because ${move.why}`;
    const reason = `Stage ${stage}, iteration ${st.iteration + 1}: ${mText(m)}. Change: ${paramsText(move.change)}, because ${move.why}.`;
    await iterate(coreApi, uid, run.run_id, s.n, { params: move.change, reason: reason.slice(0, 2000), stage });
    await savePlan(pool, run, plan);
    await tell(coreApi, run, `${head}\nNext: ${entry.next}.`);
    return `iterate ${stage}${st.iteration + 1}`;
  }
  // The stage ends. The job holds the last iteration: when that is significantly worse than the best, it runs once
  // more with the best settings (a last result within the noise of the best is kept as it is).
  if (!st.restoring && !st.tuned && st.best && st.best !== m && st.bestParams && worseThan(m, st.best)) {
    st.restoring = true; st.params = st.bestParams;
    entry.next = `the job runs once more with the best settings: ${paramsText(st.bestParams)}`;
    await iterate(coreApi, uid, run.run_id, s.n, { params: changeFrom(ranWith, st.bestParams), reason: `Stage ${stage} ends (${stopWhy}); the job runs once more with the best settings found: ${paramsText(st.bestParams)}.`, stage });
    await savePlan(pool, run, plan);
    await tell(coreApi, run, `${head}\nStage ${stage} ends (${stopWhy}). The best result was an earlier iteration, so the job runs once more with those settings: ${paramsText(st.bestParams)}.`);
    return `restore best ${stage}`;
  }
  // Stage A tuned on a subset: the full particle set with the best settings, as a new job of stage A.
  if (stage === 'A' && st.onSubset && plan.fullParticlesJob) {
    // The settings tuned on the subset, with the classes (and batch and iterations) the full particle count calls for:
    // 100 classes found best on 100k particles would be far too few on 4M.
    const params = fullSetParams(st.bestParams || ranWith, plan);
    st.closed = true;
    entry.next = `all ${fmtInt(plan.fullParticles)} particles with ${paramsText(params)}`;
    plan.A = { iteration: 0, best: null, bestParams: null, params, tried: MOVES.A.map(x => x.key).concat('subset_first'), noGain: 0, onSubset: false, particlesJob: plan.fullParticlesJob, restoring: false, tuned: true };
    const d = await queue(coreApi, uid, run.run_id, { type: 'class2d', inputs: { particles: plan.fullParticlesJob }, params, stage: 'A', reason: `Stage A tuned on a subset (${stopWhy}); now all ${fmtInt(plan.fullParticles)} particles with the best settings: ${paramsText(params)}.` });
    await savePlan(pool, run, plan);
    await tell(coreApi, run, `${head}\nStage A tuning ends (${stopWhy}). ${d.job && d.job.uid ? d.job.uid : 'A 2D job'} now runs on all ${fmtInt(plan.fullParticles)} particles of ${plan.fullParticlesJob} with the best settings: ${paramsText(params)}.`);
    return 'stage A on the full set';
  }
  const keep = j.decisions.filter(x => x.kept).map(x => x.number);
  st.closed = true;
  entry.next = `Select 2D with ${keep.length} classes`;
  plan.selectFrom = { stage, job: s.job, particles: m.particles };
  if (stage === 'A') plan.selectedA = true;
  const d = await queue(coreApi, uid, run.run_id, { type: 'select2d', inputs: { classes: s.job }, params: { keep }, why: whyText(j) });
  if (d.job && d.job.uid) plan.lastSelect = d.job.uid;
  await savePlan(pool, run, plan);
  await tell(coreApi, run, `${head}\nStage ${stage} ends (${stopWhy}). Select 2D ${d.job && d.job.uid ? d.job.uid : ''} is queued with classes ${keep.join(', ')}${stage === 'A' ? '; stage B follows on the kept particles' : '; it is the final selection'}.\n\n${historyText(plan)}\n\n${decisionsText(j)}`);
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

module.exports = { imageStats, adequacyOf, fixMove, changeFrom, historyText, fullSetParams, classMaxIn, classesFor, bigSetParams, CLASS_MAX, BIG_SET, SUBSET_OVER, SUBSET_COUNT, judge, decide, decisionsText, whyText, saveDecisions, remember, receive, handle, work, schedule, runOf, measure, gainOf, nextMove, initialParams, MOVES, MAX_ITER, JUDGE_RULES };
