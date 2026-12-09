// Locate in one picture: an instrument sends one camera picture (and its own numbers, such as the
// goniometer angles and the scale), and the AI says where the object is. First use: Scouteum's
// sample centring (skill loop-locate): where the loop and the crystal are, the loop's kind and size.
// The instrument's own (OpenCV-style) centring comes first; this is used when that fails, and to
// learn from.
//
//   POST /ai/internal/locate  {skill, instrument, requestedBy, operator?, picture: {data, id?},
//                              angles?: {name: degrees}, scale_um_per_px?, measurements?, think?}
//   -> {found, loop: {x, y, width, height, confidence} | null, crystal: {x, y, confidence} | null,
//       kind, size_um, problems: [], picture: {width, height, id, white_fraction}, model, latency_ms}
//
// Positions are pixels of the picture as sent. The model gives boxes on a 0-1000 scale of the
// picture (the way Qwen's vision models locate things); this module turns them into pixels, works
// out the size from the scale, and adds the problems it can measure itself (over-exposure, a loop
// cut by the edge, no crystal seen, low confidence). The reply is forced to one compact JSON form
// and holds no free text, so nothing the model writes reaches the instrument as words.
// A locate call gets no tools, documents or other skills, keeps no session, and is logged in
// ai_live_log (event "locate") without the picture.
const { randomUUID } = require('crypto');
const vllm = require('./vllm');
const safety = require('./safety');
const gens = require('./generations');
const live = require('./live');
const { getLimits, MB } = require('./limits');
const { requireReady } = require('./answer');
const { JobError } = require('./jobs');

const bad = (field, message) => new JobError(400, 'bad_request', message, { field });
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const round = (v, n = 1) => Math.round(v * 10 ** n) / 10 ** n;
const MAX_PIXELS = 40e6;
const ANGLE_RE = /^[a-z][a-z0-9_]{0,23}$/;
const EDGE = 4; // a loop box within this many pixels of the picture's edge is cut by it

// The reply the model must give: one line of compact JSON, forced by a regular expression (vLLM
// structured output). A JSON schema lets the model pad its answer with whitespace, which costs
// seconds at this model's speed; this form is about 80 tokens.
//   {"found":true,"loop":[x1,y1,x2,y2],"loop_confidence":0.9,"opening":[x1,y1,x2,y2],
//    "crystal":[x,y] or null,"crystal_confidence":0.8,"kind":"nylon_loop","problems":["ice"]}
function pattern(spec) {
  const n = '(1000|[0-9]{1,3})';
  const c = '(0\\.[0-9]{1,2}|1\\.0|0|1)';
  const box = `\\[${n},${n},${n},${n}\\]`;
  const p = `"(${spec.problems.join('|')})"`;
  const problems = spec.problems.length ? `\\[(${p}(,${p}){0,5})?\\]` : '\\[\\]';
  return `\\{"found":(true|false),"loop":${box},"loop_confidence":${c},"opening":${box},"crystal":(null|\\[${n},${n}\\]),`
    + `"crystal_confidence":${c},"kind":"(${spec.kinds.join('|')})","problems":${problems}\\}`;
}

const RULES = `You are the facility AI, locating objects in one picture from an instrument's camera.
Rules:
- Give positions on a 0 to 1000 scale of the picture: x from the left edge (0) to the right edge (1000), y from
  the top edge (0) to the bottom edge (1000). A box is [x1,y1,x2,y2], top-left then bottom-right.
- Use only what you see in this picture. Never guess an object that is not visible: when there is no loop, "found"
  is false and the boxes are [0,0,0,0]; when there is no crystal, "crystal" is null.
- A confidence is from 0 to 1: how sure you are of that position.
- Answer with one line of JSON in exactly this form:
{"found":true,"loop":[x1,y1,x2,y2],"loop_confidence":0.9,"opening":[x1,y1,x2,y2],"crystal":[x,y],"crystal_confidence":0.8,"kind":"...","problems":[]}`;

// Reads the picture: its size, the fraction of pure-white pixels, and a copy made to the skill's
// image spec for the model.
async function prepare(buf, spec) {
  const sharp = require('sharp');
  let meta;
  try {
    meta = await sharp(buf, { limitInputPixels: MAX_PIXELS, failOn: 'error' }).metadata();
  } catch (err) {
    throw bad('picture', 'picture: the image could not be read (JPEG, PNG or WebP).');
  }
  const width = meta.autoOrient ? meta.autoOrient.width : meta.width;
  const height = meta.autoOrient ? meta.autoOrient.height : meta.height;
  if (!(width > 0 && height > 0)) throw bad('picture', 'picture: the image has no size.');
  // White fraction on a small copy (fast; one value per pixel: the darkest channel).
  const { data, info } = await sharp(buf, { limitInputPixels: MAX_PIXELS }).rotate().resize(400, 400, { fit: 'inside' })
    .removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let white = 0;
  for (let i = 0; i < data.length; i += info.channels) {
    let min = 255;
    for (let c = 0; c < info.channels; c += 1) if (data[i + c] < min) min = data[i + c];
    if (min >= 250) white += 1;
  }
  const whiteFraction = white / (data.length / info.channels);
  const im = spec.image;
  let out = sharp(buf, { limitInputPixels: MAX_PIXELS }).rotate().resize(im.max_side, im.max_side, { fit: 'inside', withoutEnlargement: true });
  out = im.format === 'png' ? out.png() : (im.format === 'webp' ? out.webp({ quality: im.quality }) : out.jpeg({ quality: im.quality }));
  const small = await out.toBuffer();
  return { width, height, whiteFraction, url: `data:image/${im.format};base64,${small.toString('base64')}` };
}

function parseBody(b, limits) {
  if (typeof b.skill !== 'string' || !/^[a-z0-9-]{1,64}$/.test(b.skill)) throw bad('skill', 'skill: the skill\'s name.');
  if (typeof b.instrument !== 'string' || !live.REF_RE.test(b.instrument)) throw bad('instrument', 'instrument: 1 to 200 letters, digits or . _ : @ / -.');
  if (typeof b.requestedBy !== 'string' || !live.USERNAME_RE.test(b.requestedBy)) throw bad('requestedBy', 'requestedBy: the username the call runs as.');
  const operator = b.operator === undefined || b.operator === null ? null : String(b.operator).replace(/[^\P{Cc}]/gu, ' ').trim().slice(0, 100) || null;
  const p = b.picture && typeof b.picture === 'object' ? b.picture : null;
  const m = p && typeof p.data === 'string' ? live.IMAGE_RE.exec(p.data) : null;
  if (!m) throw bad('picture', 'picture.data: a data: URL (JPEG, PNG or WebP, base64).');
  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length) throw bad('picture', 'The picture is empty.');
  if (buf.length > limits.maxImageMB * MB) throw new JobError(413, 'too_large', `The picture is larger than ${limits.maxImageMB} MB.`);
  const id = p.id === undefined || p.id === null ? null : String(p.id).slice(0, 200);
  const angles = {};
  if (b.angles !== undefined && b.angles !== null) {
    if (typeof b.angles !== 'object' || Array.isArray(b.angles)) throw bad('angles', 'angles: an object of angle names and degrees, for example {"omega": 90}.');
    for (const [k, v] of Object.entries(b.angles).slice(0, 8)) {
      if (!ANGLE_RE.test(k) || num(v) === null) throw bad('angles', `angles.${k}: a number of degrees.`);
      angles[k] = round(v, 2);
    }
  }
  const scale = b.scale_um_per_px === undefined || b.scale_um_per_px === null ? null : num(b.scale_um_per_px);
  if (b.scale_um_per_px !== undefined && b.scale_um_per_px !== null && !(scale > 0 && scale < 1000)) throw bad('scale_um_per_px', 'scale_um_per_px: micrometres per pixel of the picture as sent.');
  const measurements = b.measurements && typeof b.measurements === 'object' && !Array.isArray(b.measurements) ? b.measurements : null;
  const think = b.think === undefined || b.think === null || b.think === false ? 'off' : (b.think === 'low' ? 'low' : (b.think === true ? 'on' : null));
  if (!think) throw bad('think', 'think: false, true or "low".');
  return { skill: b.skill, instrument: b.instrument, requestedBy: b.requestedBy, operator, buf, id, angles, scale, measurements, think };
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const conf = v => round(clamp(num(v) ?? 0, 0, 1), 2);
// A 0-1000 box -> pixels of the picture, or null when it is empty.
function boxPx(box, w, h) {
  if (!Array.isArray(box) || box.length !== 4 || box.some(v => num(v) === null)) return null;
  const [a, b, c, d] = box.map(v => clamp(v, 0, 1000));
  const x1 = Math.min(a, c) * w / 1000; const x2 = Math.max(a, c) * w / 1000;
  const y1 = Math.min(b, d) * h / 1000; const y2 = Math.max(b, d) * h / 1000;
  if (x2 - x1 < 1 || y2 - y1 < 1) return null;
  return { x1, y1, x2, y2 };
}

// The model's JSON -> the reply for the instrument.
function finish(spec, pic, scale, raw) {
  let r;
  try { r = JSON.parse(raw); } catch (err) { r = null; }
  const out = { found: false, loop: null, crystal: null, kind: null, size_um: null, problems: [], picture: { width: pic.width, height: pic.height, id: pic.id, white_fraction: round(pic.whiteFraction, 3) } };
  const add = p => { if (!out.problems.includes(p)) out.problems.push(p); };
  if (pic.whiteFraction > spec.over_exposed_above) add('over_exposed');
  if (!r || typeof r !== 'object') { add('error'); return out; }
  const loop = r.found === true ? boxPx(r.loop, pic.width, pic.height) : null;
  for (const p of Array.isArray(r.problems) ? r.problems : []) if (spec.problems.includes(p)) add(p);
  if (!loop) { add('no_loop'); return out; }
  out.found = true;
  out.loop = { x: round((loop.x1 + loop.x2) / 2), y: round((loop.y1 + loop.y2) / 2), width: round(loop.x2 - loop.x1), height: round(loop.y2 - loop.y1), confidence: conf(r.loop_confidence) };
  out.kind = spec.kinds.includes(r.kind) ? r.kind : 'unknown';
  // The size is the opening's diameter (the loop itself when no opening is given): its longer
  // side, which stays the full diameter when the loop is seen at an angle.
  const opening = boxPx(r.opening, pic.width, pic.height) || loop;
  if (scale) out.size_um = Math.round(Math.max(opening.x2 - opening.x1, opening.y2 - opening.y1) * scale);
  if (loop.x1 <= EDGE || loop.y1 <= EDGE || loop.x2 >= pic.width - EDGE || loop.y2 >= pic.height - EDGE) add('loop_cut_by_edge');
  if (out.loop.confidence < spec.min_confidence) add('low_confidence');
  const c = r.crystal;
  if (Array.isArray(c) && c.length === 2 && num(c[0]) !== null && num(c[1]) !== null) {
    out.crystal = { x: round(clamp(c[0], 0, 1000) * pic.width / 1000), y: round(clamp(c[1], 0, 1000) * pic.height / 1000), confidence: conf(r.crystal_confidence) };
  } else add('crystal_not_seen');
  return out;
}

function messagesFor(skill, t, pic) {
  const facts = {
    picture: { width: pic.width, height: pic.height },
    ...(Object.keys(t.angles).length ? { goniometer_degrees: t.angles } : {}),
    ...(t.scale ? { scale_um_per_px: t.scale } : {}),
    white_fraction: round(pic.whiteFraction, 2),
    ...(t.measurements ? { measurements: t.measurements } : {})
  };
  const kinds = skill.spec.kinds.join(', ');
  const problems = skill.spec.problems.join(', ') || 'none';
  return [
    { role: 'system', content: `${RULES}\n\nThe skill: ${skill.name}\n${skill.body}` },
    {
      role: 'user',
      content: [
        { type: 'image_url', image_url: { url: pic.url } },
        { type: 'text', text: `The instrument's numbers for this picture: ${JSON.stringify(facts)}\nKinds: ${kinds}. Problems you may report: ${problems}. Answer with the one line of JSON.` }
      ]
    }
  ];
}

// One locate call for user `user` at `level` (the route, or the benchmark with bench: true).
async function run(coreApi, { user, level, service, input, bench = false }) {
  live.setPool(coreApi.pool);
  const startedAt = Date.now();
  const limits = await getLimits(coreApi.pool);
  const t = parseBody(input, limits);
  const log = { session: randomUUID(), event: 'locate', service, userId: user.id, operator: t.operator, instrument: t.instrument, skill: t.skill, think: t.think, frames: 1 };
  try {
    const skill = await live.liveSkill(coreApi.pool, level, t.skill);
    if (skill.spec.reply !== 'locate') throw new JobError(409, 'not_locate', `The skill ${skill.name} is a step-by-step live skill: open a live session (POST /ai/internal/live).`);
    if (t.think !== 'off' && skill.spec.thinking === 'off') throw bad('think', `The skill ${skill.name} never thinks.`);
    if (gens.held()) throw new JobError(503, 'busy', 'The AI model is being changed.', { retry_after_s: 60, reason: 'switching' });
    let o;
    try { o = await requireReady(coreApi); } catch (err) { throw new JobError(503, 'busy', 'The AI is not ready.', { retry_after_s: 60, reason: err.code || 'not_ready' }); }
    log.keyword = o.keyword;
    const caps = o.model ? o.model.capabilities : [];
    if (!caps.includes('vision')) throw new JobError(409, 'model_unavailable', `The loaded model (${o.keyword}) cannot read images.`, { loaded: o.keyword });
    const pic = { ...(await prepare(t.buf, skill.spec)), id: t.id };

    const body = {
      model: o.vllm.modelId, messages: messagesFor(skill, t, pic), max_tokens: t.think === 'off' ? 200 : 6000, temperature: t.think === 'off' ? 0 : 0.6,
      structured_outputs: { regex: pattern(skill.spec) }
    };
    if (caps.includes('thinking')) {
      body.chat_template_kwargs = t.think === 'off' ? { enable_thinking: false } : (t.think === 'low' ? { enable_thinking: true, reasoning_effort: 'low' } : { enable_thinking: true });
    }
    const deadline = t.think === 'off' ? skill.spec.deadline_s : live.THINK_DEADLINE_S;
    const abort = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; abort.abort(); }, deadline * 1000);
    let text = '';
    let firstAt = null;
    try {
      await vllm.streamChat(o.cfg, body, {
        signal: abort.signal,
        onDelta: (d) => { if ((d.content || d.reasoning) && !firstAt) firstAt = Date.now(); if (d.content) text += d.content; },
        onUsage: (u) => { log.tokensIn = u.prompt_tokens; log.tokensOut = u.completion_tokens; }
      });
    } catch (err) {
      if (timedOut) {
        log.status = 'timeout';
        const out = finish(skill.spec, pic, t.scale, '{}');
        out.problems = out.problems.filter(p => p !== 'error').concat('timeout');
        return { ...out, model: o.keyword, latency_ms: Date.now() - startedAt };
      }
      throw new JobError(502, 'model_error', err.vllmStatus === 400 ? 'The model refused this picture (a bad image, or too large).' : 'The AI could not be reached.');
    } finally {
      clearTimeout(timer);
      log.firstTokenMs = firstAt ? firstAt - startedAt : null;
    }
    const at = text.indexOf('</think>');
    if (at >= 0) text = text.slice(at + 8);
    const reply = finish(skill.spec, pic, t.scale, text.trim());
    Object.assign(log, { actionType: reply.found ? reply.kind : 'none', dx: reply.loop ? reply.loop.x : null, dy: reply.loop ? reply.loop.y : null, confidence: reply.loop ? reply.loop.confidence : null, done: reply.found, status: 'ok' });
    return { ...reply, model: o.keyword, latency_ms: Date.now() - startedAt };
  } catch (err) {
    log.status = 'failed';
    log.code = err.code || 'internal';
    throw err;
  } finally {
    log.ms = Date.now() - startedAt;
    if (!bench) live.logRow(log);
  }
}

// The route: Nucleo's service token; the call runs as requestedBy.
async function locate(coreApi, req) {
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  if (typeof b.requestedBy !== 'string' || !live.USERNAME_RE.test(b.requestedBy)) throw bad('requestedBy', 'requestedBy: the username the call runs as.');
  const user = await coreApi.findServiceUser(req, { username: b.requestedBy }).catch(() => null);
  if (!user) throw new JobError(403, 'forbidden', 'This user does not exist, cannot sign in, or may not use the AI module.');
  const level = await safety.levelFor(coreApi, user);
  return run(coreApi, { user: { id: user.id, username: user.username }, level, service: req.service.name, input: b });
}

module.exports = { locate, run, finish, pattern, boxPx };
