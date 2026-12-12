// Live sessions: an instrument's camera (TemControl's Flucam now, other cameras later) and the
// AI, one decision per turn. Nucleo owns the stream and the instrument; it opens a session for
// a live skill, sends each turn with the newest frame (made to the skill's image spec) and the
// instrument's own measurements, and passes the reply to the instrument agent. Nucleo never acts
// on a reply; the agent checks it against its own hard limits and may refuse.
// Plan: video-ai-plan-08-12-2026.md (decided 08/12/2026).
//
//   POST   /ai/internal/live                 {skill, instrument, requestedBy, operator?}  -> 201 {session, image, ...}
//   POST   /ai/internal/live/:id/turns       {turn, frames|frame, measurements, state?, last_action?, text?, think?}
//   GET    /ai/internal/live/:id             -> the session's state
//   DELETE /ai/internal/live/:id             -> 204
//
// The model never measures positions: the instrument's centroid and screen centre are in the
// turn. The model looks at the frame and the numbers and chooses an action and a gain; this
// module turns that into dx/dy (pixels of the named frame), clamps it to the skill's limits and
// fills stop_reason. The reply is forced to one form (vLLM structured output: a JSON schema, or
// the same fields as a regular expression), so every model answers in the same form.
//
// A live session gets no tools, documents, files or other skills: only the skill's text, the
// turns and the frames. Sessions live in memory (10 minutes without a turn ends one). Each turn
// is logged in ai_live_log without frames or text.
const { randomUUID } = require('crypto');
const vllm = require('./vllm');
const safety = require('./safety');
const skillsLib = require('./skills');
const gens = require('./generations');
const { getLimits, MB } = require('./limits');
const { requireReady, dateLine } = require('./answer');
const { JobError } = require('./jobs');
const { TEM_ACTIONS, TEM_ALL, REFERENCE_SKILL, vacuumNotReady } = require('./temActions');

const IDLE_MS = 10 * 60 * 1000;
const MAX_SESSIONS = 8;
const HISTORY = 6;                 // turns kept as text for the model
const MAX_FRAMES = 2;              // images in one turn
const THINK_DEADLINE_S = 120;      // a thinking turn (plan, final check, recovery)
const READY_EVERY_MS = 15000;      // how often a session re-checks that the model is ready
const IMAGE_RE = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/;
const ACTION_RE = /^[a-z][a-z0-9_]{1,31}$/;
const MEASURE_RE = /^[a-z][a-z0-9_]{0,39}$/;
const REF_RE = /^[A-Za-z0-9_.:@/-]{1,200}$/;
const USERNAME_RE = /^[A-Za-z0-9_.@-]{1,64}$/;
const STOP_REASONS = ['done', 'low_confidence', 'limit', 'timeout', 'not_visible', 'operator', 'error'];
const MODEL_STOPS = ['done', 'not_visible', 'operator'];
const THINKING = ['off', 'plan_and_check', 'on'];

const isAdvice = type => /_advice$/.test(type);
const bad = (field, message) => new JobError(400, 'bad_request', message, { field });
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const round = (v, n = 1) => Math.round(v * 10 ** n) / 10 ** n;

// ---- live skill fields ---------------------------------------------------------------------
// Frontmatter of a live skill (all optional except live and actions):
//   live: true
//   actions: beam_shift, none, stop                      allowed action types ("none" and "stop" always); a name
//                                                        ending in "_advice" moves nothing (advice to the operator)
//                                                        and does not count toward the step limits
//   moves: beam_shift=centroid                           which measured point an action brings to the target
//   target: screen_centre                                the measured target point (default: frame centre)
//   image: 1024 jpeg 90                                  max side, format, quality for Nucleo
//   measurements: centroid, radius, peak                 expected measurement names (for the prompt)
//   limits: max_step_px=200, max_steps=20, max_total_px=800, done_px=8
//   deadline_s: 5
//   thinking: plan_and_check                             off | plan_and_check | on
//   min_confidence: 0.5
//   reply_form: schema                                   schema (a JSON schema) or regex (the same fields forced as
//                                                        one compact line, no padding): how vLLM forces the reply
//   actions: temcontrol, ...                             (values: model) "temcontrol" stands for every TemControl
//                                                        action (lib/temActions.js), with its unit, two numbers or
//                                                        one, field and hard limits; the skill may narrow a limit,
//                                                        never widen it
//   values: model                                        the model gives each action's numbers itself (dx, dy, and a
//                                                        field where one is listed) instead of a gain on a measured
//                                                        offset, with a one-line reason (what it expects to see; for
//                                                        risky TemControl actions also "risk: ..."); "none" and "stop"
//                                                        are not offered: done ends, and stop_reason "operator" stops
//                                                        when acting would be unsafe. A skill with any TemControl
//                                                        action also gets the skill tem-control-reference
//   units: beam_shift=px, exposure=ms                    the unit of each action's numbers (values: model); an action
//                                                        with no unit takes no numbers (dx = dy = 0)
//   action_limits: exposure=0.1..400, stage_move=2e-5    hard limits of dx and dy per action (values: model): "max"
//                                                        means -max..max; an action outside them is refused with the
//                                                        reason, shown on the next turn; px actions also max_step_px
//   action_fields: stigmator_change=Condenser|Objective  an action's "field" and its allowed values (values: model)
//   xy_actions: beam_shift, stage_move                   actions that take two numbers, dx and dy (values: model);
//                                                        any other action with a unit takes dx only (dy is 0)
//   done_check: beam_shift 2 30                          "done" is refused until that many moves of that action were
//                                                        applied, two of them in directions at least that many
//                                                        degrees apart (values: model)
//   done_check: wobble intensity_change 0.015 2 c2_aperture_move
//                                                        or: "done" is refused until, since the last move of anything
//                                                        else (exposure aside), frames were measured with that
//                                                        action's applied sum at +0.015 and at -0.015 whose beam
//                                                        centres ("centroid") are within 2 % of the beam's width
//                                                        (2 x "radius"), and the sum is back at 0. Each turn the
//                                                        model gets these wobble results and the next step; with a
//                                                        corrector, the move that should bring the centres together,
//                                                        from the measured effect of earlier moves (two trial moves
//                                                        first) (values: model)
//   size_check: focused=radius, spread=spread_radius     a hard check: the module measures the bright area of the
//   size_state: intensity_state                          newest frame and compares its radius with the measured one
//                                                        (by state; "size_check: radius" without states). More than
//                                                        SIZE_FACTOR times larger or smaller: the measurements do
//                                                        not belong to the frame, and the reply moves nothing
const SIZE_FACTOR = 3;
const DEFAULT_LIMITS = { max_step_px: 200, max_steps: 20, max_total_px: 800, done_px: 8 };

function listOf(v) { return String(v || '').split(',').map(x => x.trim()).filter(Boolean); }
function pairsOf(v) {
  const out = {};
  for (const part of String(v || '').split(/[,;]/)) {
    const m = /^\s*([a-z][a-z0-9_]*)\s*=\s*([A-Za-z0-9_.-]+)\s*$/.exec(part);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

// The live spec of a skill's frontmatter fields, or null when the skill is not live.
// Throws an Error with a plain message when a field is wrong (Setup -> Skills shows it).
function specOf(fields) {
  if (!fields || String(fields.live || '').toLowerCase() !== 'true') return null;
  const listed = listOf(fields.actions);
  const actions = [...new Set([...listed.flatMap(a => (a === TEM_ALL ? Object.keys(TEM_ACTIONS) : [a])), 'none', 'stop'])];
  if (actions.some(a => !ACTION_RE.test(a))) throw new Error('actions: names of lowercase letters, digits and "_", separated by commas.');
  const moves = pairsOf(fields.moves);
  for (const a of Object.keys(moves)) if (!actions.includes(a)) throw new Error(`moves: "${a}" is not one of the actions.`);
  const img = String(fields.image || '1024 jpeg 90').trim().split(/\s+/);
  const image = { max_side: Number(img[0]), format: (img[1] || 'jpeg').toLowerCase(), quality: Number(img[2] || 90) };
  if (!Number.isInteger(image.max_side) || image.max_side < 128 || image.max_side > 4096) throw new Error('image: the first value is the longest side in pixels, 128 to 4096.');
  if (!['jpeg', 'png', 'webp'].includes(image.format)) throw new Error('image: the format is jpeg, png or webp.');
  if (!Number.isInteger(image.quality) || image.quality < 50 || image.quality > 100) throw new Error('image: the quality is 50 to 100.');
  const limits = { ...DEFAULT_LIMITS };
  for (const [k, v] of Object.entries(pairsOf(fields.limits))) {
    if (!(k in DEFAULT_LIMITS)) throw new Error(`limits: "${k}" is not a known limit (${Object.keys(DEFAULT_LIMITS).join(', ')}).`);
    const n = Number(v);
    if (!(n > 0) || n > 100000) throw new Error(`limits: ${k} must be a positive number.`);
    limits[k] = n;
  }
  const deadline = fields.deadline_s ? Number(fields.deadline_s) : 5;
  if (!(deadline >= 1 && deadline <= 60)) throw new Error('deadline_s: 1 to 60 seconds.');
  const thinking = String(fields.thinking || 'plan_and_check').trim();
  if (!THINKING.includes(thinking)) throw new Error(`thinking: one of ${THINKING.join(', ')}.`);
  const minConfidence = fields.min_confidence ? Number(fields.min_confidence) : 0.5;
  if (!(minConfidence >= 0 && minConfidence <= 1)) throw new Error('min_confidence: 0 to 1.');
  const measurements = listOf(fields.measurements);
  if (measurements.some(m => !MEASURE_RE.test(m))) throw new Error('measurements: names of lowercase letters, digits and "_".');
  const target = String(fields.target || 'screen_centre').trim();
  if (!MEASURE_RE.test(target)) throw new Error('target: a measurement name.');
  // reply: step (default; a session, one action per turn) or locate (one picture in, positions out: lib/locate.js)
  const reply = String(fields.reply || 'step').trim();
  if (!['step', 'locate'].includes(reply)) throw new Error('reply: step or locate.');
  const replyForm = String(fields.reply_form || 'schema').trim();
  if (!['schema', 'regex'].includes(replyForm)) throw new Error('reply_form: schema or regex.');
  // size_check: "state=measurement, ..." (by the state measurement size_state) or one measurement name
  const sizeRaw = String(fields.size_check || '').trim();
  const sizeCheck = !sizeRaw ? null : (sizeRaw.includes('=') ? pairsOf(sizeRaw) : { '*': sizeRaw });
  const sizeState = fields.size_state ? String(fields.size_state).trim() : null;
  if (sizeCheck) {
    const names = Object.values(sizeCheck);
    if (!names.length || names.some(m => !MEASURE_RE.test(m))) throw new Error('size_check: a measurement name, or state=measurement pairs separated by commas.');
    if (!sizeCheck['*'] && !(sizeState && MEASURE_RE.test(sizeState))) throw new Error('size_state: the measurement that gives the state, needed when size_check names states.');
  }
  // values: model (the model gives the numbers), with units, hard limits and fields per action
  const values = String(fields.values || 'module').trim();
  if (!['module', 'model'].includes(values)) throw new Error('values: module or model.');
  const units = pairsOf(fields.units);
  const actionLimits = {};
  for (const [a, v] of Object.entries(pairsOf(fields.action_limits))) {
    const parts = String(v).split('..');
    const n = parts.map(x => (/^-?[0-9]*\.?[0-9]+(?:e-?[0-9]+)?$/i.test(x) ? Number(x) : NaN));
    const lo = parts.length === 1 ? -Math.abs(n[0]) : (parts.length === 2 ? n[0] : NaN);
    const hi = parts.length === 1 ? Math.abs(n[0]) : (parts.length === 2 ? n[1] : NaN);
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo > hi) throw new Error(`action_limits: "${a}=${v}" must be max or min..max.`);
    actionLimits[a] = { min: lo, max: hi };
  }
  const actionFields = {};
  for (const part of String(fields.action_fields || '').split(/[;,]/)) {
    if (!part.trim()) continue;
    const m = /^\s*([a-z][a-z0-9_]*)\s*=\s*([A-Za-z0-9_|-]+)\s*$/.exec(part);
    if (!m) throw new Error('action_fields: action=Value1|Value2, separated by ";".');
    actionFields[m[1]] = m[2].split('|').filter(Boolean);
  }
  for (const a of [...Object.keys(units), ...Object.keys(actionLimits), ...Object.keys(actionFields)]) {
    if (!actions.includes(a)) throw new Error(`units, action_limits and action_fields: "${a}" is not one of the actions.`);
  }
  // TemControl's own actions: unit, xy and field from lib/temActions.js where the skill gives none; their limits
  // always apply, narrowed by the skill's own (a limit outside them is refused when the skill is read).
  if (values === 'model') {
    for (const a of actions) {
      const t = TEM_ACTIONS[a];
      if (!t) continue;
      if (t.unit && !units[a]) units[a] = t.unit;
      if (t.fields && !actionFields[a]) actionFields[a] = t.fields;
      if (t.limit) {
        const own = actionLimits[a];
        if (own && (own.min < t.limit.min || own.max > t.limit.max)) throw new Error(`action_limits: ${a} may not go beyond TemControl's limit ${t.limit.min}..${t.limit.max}.`);
        actionLimits[a] = own || { ...t.limit };
      }
    }
  }
  const xyActions = [...new Set([...listOf(fields.xy_actions), ...(values === 'model' ? actions.filter(a => TEM_ACTIONS[a] && TEM_ACTIONS[a].xy) : [])])];
  const tem = values === 'model' ? actions.filter(a => TEM_ACTIONS[a]) : [];
  const riskActions = tem.filter(a => TEM_ACTIONS[a].risk);
  const integerActions = tem.filter(a => TEM_ACTIONS[a].integer);
  for (const a of xyActions) if (!actions.includes(a)) throw new Error(`xy_actions: "${a}" is not one of the actions.`);
  let doneCheck = null;
  const w = fields.done_check && /^\s*wobble\s+([a-z][a-z0-9_]*)\s+([0-9.]+)\s+([0-9.]+)(?:\s+([a-z][a-z0-9_]*))?\s*$/.exec(String(fields.done_check));
  if (w) {
    if (!actions.includes(w[1]) || xyActions.includes(w[1]) || !(Number(w[2]) > 0) || !(Number(w[3]) > 0 && Number(w[3]) <= 50) || (w[4] && (!actions.includes(w[4]) || !xyActions.includes(w[4])))) throw new Error('done_check: wobble, a one-number action, the amplitude, the percent of the beam width and optionally the xy action that corrects it, e.g. "wobble intensity_change 0.015 2 c2_aperture_move".');
    doneCheck = { kind: 'wobble', action: w[1], amplitude: Number(w[2]), percent: Number(w[3]), corrector: w[4] || null };
  } else if (fields.done_check) {
    const m = /^\s*([a-z][a-z0-9_]*)\s+([0-9]+)\s+([0-9.]+)\s*$/.exec(String(fields.done_check));
    if (!m || !actions.includes(m[1]) || !xyActions.includes(m[1]) || !(Number(m[2]) >= 1) || !(Number(m[3]) >= 0 && Number(m[3]) <= 90)) throw new Error('done_check: an xy action, a count and an angle (0 to 90 degrees), e.g. "beam_shift 2 30"; or "wobble <action> <amplitude> <percent>".');
    doneCheck = { kind: 'moves', action: m[1], moves: Number(m[2]), degrees: Number(m[3]) };
  }
  if (values === 'model' && replyForm === 'regex') throw new Error('values: model needs reply_form: schema.');
  const spec = { reply, reply_form: replyForm, values, units, action_limits: actionLimits, action_fields: actionFields, xy_actions: xyActions, risk_actions: riskActions, integer_actions: integerActions, temcontrol: tem.length > 0, done_check: doneCheck, size_check: sizeCheck, size_state: sizeCheck && !sizeCheck['*'] ? sizeState : null, actions, moves, target, image, limits, deadline_s: deadline, thinking, min_confidence: minConfidence, measurements };
  if (reply === 'locate') {
    // kinds: the object types the model may name ("unknown" is always allowed)
    // problems: what the model may report about the picture (the system adds its own: see lib/locate.js)
    // over_exposed_above: the fraction of pure-white pixels above which the picture is over-exposed
    spec.kinds = [...new Set([...listOf(fields.kinds), 'unknown'])];
    spec.problems = listOf(fields.problems);
    if ([...spec.kinds, ...spec.problems].some(a => !ACTION_RE.test(a))) throw new Error('kinds and problems: names of lowercase letters, digits and "_", separated by commas.');
    spec.over_exposed_above = fields.over_exposed_above ? Number(fields.over_exposed_above) : 0.5;
    if (!(spec.over_exposed_above > 0 && spec.over_exposed_above <= 1)) throw new Error('over_exposed_above: a fraction above 0, at most 1.');
  }
  return spec;
}

// ---- the reply schema -----------------------------------------------------------------------
// The actions the model may choose when it gives the numbers itself: never "none" or "stop".
const modelActions = spec => spec.actions.filter(a => a !== 'none' && a !== 'stop');
function replySchema(spec) {
  if (spec.values === 'model') {
    const fieldValues = [...new Set(Object.values(spec.action_fields).flat())];
    return {
      type: 'object',
      additionalProperties: false,
      required: ['observation', 'reason', 'risk', 'action', 'advice', 'confidence', 'done', 'stop_reason'],
      properties: {
        observation: { type: 'string' },
        reason: { type: 'string' },
        risk: { type: 'string' },
        action: {
          type: 'object',
          additionalProperties: false,
          required: ['type', 'dx', 'dy', 'field'],
          properties: {
            type: { type: 'string', enum: modelActions(spec) },
            dx: { type: 'number' },
            dy: { type: 'number' },
            field: { type: 'string', enum: ['', ...fieldValues] }
          }
        },
        advice: { type: 'string' },
        confidence: { type: 'number' },
        done: { type: 'boolean' },
        stop_reason: { type: ['string', 'null'], enum: ['done', 'operator', null] }
      }
    };
  }
  return {
    type: 'object',
    additionalProperties: false,
    required: ['observation', 'advice', 'action', 'confidence', 'done', 'stop_reason'],
    properties: {
      observation: { type: 'string' },
      advice: { type: 'string' },
      action: {
        type: 'object',
        additionalProperties: false,
        required: ['type', 'gain'],
        properties: { type: { type: 'string', enum: spec.actions }, gain: { type: 'number' } }
      },
      confidence: { type: 'number' },
      done: { type: 'boolean' },
      stop_reason: { type: ['string', 'null'], enum: [...MODEL_STOPS, null] }
    }
  };
}

// The same reply as one compact JSON line, forced by a regular expression (reply_form: regex):
// the texts are plain (no quotes, backslashes or line breaks) and at most 300 characters.
function replyPattern(spec) {
  const text = '"[^"\\\\\\n\\r]{0,300}"';
  const frac = '(0|1|0\\.[0-9]{1,2}|1\\.0)';
  const types = spec.actions.join('|');
  const stops = MODEL_STOPS.map(x => `"${x}"`).join('|');
  return `\\{"observation":${text},"advice":${text},"action":\\{"type":"(${types})","gain":${frac}\\},"confidence":${frac},"done":(true|false),"stop_reason":(null|${stops})\\}`;
}

// The hard size check (size_check): null when it does not apply or cannot tell, else
// { seen, measured, name, state, mismatch }. The bright area is what lies above half-way between
// the background (5th percentile) and the peak (99.5th percentile) of the newest frame.
async function sizeCheckOf(spec, t) {
  if (!spec.size_check) return null;
  const state = spec.size_state ? String(t.measurements[spec.size_state] ?? '') : null;
  const name = spec.size_check['*'] || (state ? spec.size_check[state] : null);
  const measured = name ? num(t.measurements[name]) : null;
  if (!(measured > 0)) return null;
  const f = t.frames[t.frames.length - 1];
  const m = IMAGE_RE.exec(f.url);
  if (!m) return null;
  try {
    const sharp = require('sharp');
    const { data, info } = await sharp(Buffer.from(m[2], 'base64'), { limitInputPixels: 40e6 }).greyscale()
      .resize(512, 512, { fit: 'inside' }).raw().toBuffer({ resolveWithObject: true });
    const v = Uint8Array.from(data).sort();
    const bg = v[Math.floor(v.length * 0.05)];
    const peak = v[Math.floor(v.length * 0.995)];
    if (peak - bg < 20) return null; // no clear bright area: the model and the skill decide
    const thr = bg + (peak - bg) / 2;
    let n = 0;
    for (const x of data) if (x > thr) n += 1;
    const seen = Math.sqrt(n / Math.PI) * (f.width / info.width);
    const ratio = seen / measured;
    return { seen: round(seen), measured: round(measured), name, state, mismatch: ratio > SIZE_FACTOR || ratio < 1 / SIZE_FACTOR };
  } catch (err) {
    return null;
  }
}

// ---- sessions -------------------------------------------------------------------------------
const sessions = new Map();

function sweep() {
  const now = Date.now();
  for (const [id, s] of sessions) if (now - s.lastAt > IDLE_MS && !s.busy) { sessions.delete(id); logEvent(s, 'close', { code: 'idle' }); }
}
setInterval(sweep, 60000).unref();

let poolRef = null;
async function logRow(r) {
  if (!poolRef) return;
  try {
    await poolRef.query(
      `INSERT INTO ai_live_log (session_id, event, turn, service, user_id, operator, instrument, skill, keyword, think, frame_seq, frames,
         action_type, dx, dy, gain, confidence, done, stop_reason, status, code, prompt_tokens, completion_tokens, first_token_ms, duration_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [r.session, r.event, r.turn ?? null, r.service, r.userId, r.operator || null, r.instrument, r.skill, r.keyword || null, r.think || null,
        r.frameSeq ?? null, r.frames ?? null, r.actionType || null, r.dx ?? null, r.dy ?? null, r.gain ?? null, r.confidence ?? null,
        r.done === undefined || r.done === null ? null : (r.done ? 1 : 0), r.stopReason || null, r.status, r.code || null,
        r.tokensIn ?? null, r.tokensOut ?? null, r.firstTokenMs ?? null, r.ms ?? null]
    );
  } catch (err) {
    console.error('[ai] could not log a live turn');
  }
}
function logEvent(s, event, extra = {}) {
  return logRow({ session: s.id, event, service: s.service, userId: s.user.id, operator: s.operator, instrument: s.instrument, skill: s.skill.name, keyword: s.keyword, status: 'ok', ...extra });
}

function publicView(s) {
  return {
    session: s.id, skill: s.skill.name, instrument: s.instrument, operator: s.operator, model: s.keyword,
    image: s.spec.image, deadline_s: s.spec.deadline_s, thinking: s.spec.thinking, actions: s.spec.actions, limits: s.spec.limits,
    turns: s.turns.length, steps: s.steps, moved_px: round(s.moved), busy: s.busy, opened_at: new Date(s.createdAt).toISOString()
  };
}

// The TemControl reference (what each action does, its checks, risks and undo) for a skill with TemControl actions:
// the switched-on copy in Setup -> Skills when there is one for this level (staff may edit it), else the module's own.
async function referenceOf(pool, level) {
  try { return skillsLib.parse((await skillsLib.view(pool, level, REFERENCE_SKILL)).content).body; } catch (err) { /* the module's copy */ }
  const own = skillsLib.ready().find(r => r.name === REFERENCE_SKILL);
  return own ? skillsLib.parse(own.content).body : null;
}

// The live skill `name`, switched on and allowed at `level`, with its spec.
async function liveSkill(pool, level, name) {
  let v;
  try { v = await skillsLib.view(pool, level, name); } catch (err) {
    throw new JobError(404, 'no_skill', `There is no switched-on skill "${name}" for this user's level.`);
  }
  const p = skillsLib.parse(v.content);
  let spec;
  try { spec = specOf(p.fields); } catch (err) { throw new JobError(409, 'bad_skill', `The skill ${name} has a wrong live field: ${err.message}`); }
  if (!spec) throw new JobError(409, 'not_live', `The skill ${name} is not a live skill.`);
  return { name: p.name, description: p.description, body: p.body, spec, reference: spec.temcontrol ? await referenceOf(pool, level) : null };
}

async function open(coreApi, req) {
  poolRef = coreApi.pool;
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  if (typeof b.skill !== 'string' || !/^[a-z0-9-]{1,64}$/.test(b.skill)) throw bad('skill', 'skill: the live skill\'s name.');
  if (typeof b.instrument !== 'string' || !REF_RE.test(b.instrument)) throw bad('instrument', 'instrument: 1 to 200 letters, digits or . _ : @ / -.');
  if (typeof b.requestedBy !== 'string' || !USERNAME_RE.test(b.requestedBy)) throw bad('requestedBy', 'requestedBy: the username the session runs as.');
  const operator = b.operator === undefined || b.operator === null ? null : String(b.operator).replace(/[^\P{Cc}]/gu, ' ').trim().slice(0, 100) || null;
  sweep();
  if (sessions.size >= MAX_SESSIONS) throw new JobError(503, 'busy', 'Too many live sessions are open.', { retry_after_s: 30, reason: 'sessions_full' });

  const user = await coreApi.findServiceUser(req, { username: b.requestedBy }).catch(() => null);
  if (!user) throw new JobError(403, 'forbidden', 'This user does not exist, cannot sign in, or may not use the AI module.');
  const level = await safety.levelFor(coreApi, user);
  const skill = await liveSkill(coreApi.pool, level, b.skill);
  if (skill.spec.reply !== 'step') throw new JobError(409, 'not_step', `The skill ${skill.name} locates things in one picture: use POST /ai/internal/locate.`);
  if (gens.held()) throw new JobError(503, 'busy', 'The AI model is being changed.', { retry_after_s: 60, reason: 'switching' });
  let o;
  try { o = await requireReady(coreApi); } catch (err) { throw new JobError(503, 'busy', 'The AI is not ready.', { retry_after_s: 60, reason: err.code || 'not_ready' }); }
  const caps = o.model ? o.model.capabilities : [];
  if (!caps.includes('vision')) throw new JobError(409, 'model_unavailable', `The loaded model (${o.keyword}) cannot read images.`, { loaded: o.keyword });

  const s = {
    id: randomUUID(), service: req.service.name, user: { id: user.id, username: user.username }, level, operator, instrument: b.instrument,
    skill, spec: skill.spec, keyword: o.keyword, ready: { o, at: Date.now() }, createdAt: Date.now(), lastAt: Date.now(),
    turns: [], lastTurn: 0, steps: 0, moved: 0, pending: null, busy: false
  };
  sessions.set(s.id, s);
  await logEvent(s, 'open');
  return publicView(s);
}

function find(req) {
  const s = sessions.get(String(req.params.id || ''));
  if (!s || s.service !== req.service.name) throw new JobError(404, 'not_found', 'There is no such live session (closed, or idle for 10 minutes).');
  return s;
}
function get(req) { return publicView(find(req)); }
async function close(req) {
  const s = find(req);
  if (s.abort) s.abort.abort();
  sessions.delete(s.id);
  await logEvent(s, 'close', { code: 'closed' });
}

// ---- one turn -------------------------------------------------------------------------------
function point(v) {
  if (!v || typeof v !== 'object') return null;
  const x = num(v.x); const y = num(v.y);
  return x === null || y === null ? null : { x, y };
}

function parseTurn(b, s, limits) {
  if (!Number.isInteger(b.turn) || b.turn < 1) throw bad('turn', 'turn: 1, 2, 3, ... in order.');
  if (b.turn <= s.lastTurn) throw new JobError(409, 'old_turn', `Turn ${b.turn} was already answered; the next is ${s.lastTurn + 1}.`);
  const list = Array.isArray(b.frames) ? b.frames : (b.frame ? [b.frame] : []);
  if (!list.length || list.length > MAX_FRAMES) throw bad('frames', `frames: 1 or ${MAX_FRAMES} frames, newest last.`);
  const frames = list.map((f, i) => {
    const data = f && typeof f.data === 'string' ? f.data : null;
    const m = data && IMAGE_RE.exec(data);
    if (!m) throw bad('frames', `Frame ${i + 1}: data must be a data: URL (JPEG, PNG or WebP, base64).`);
    const size = Buffer.from(m[2], 'base64').length;
    if (!size) throw bad('frames', `Frame ${i + 1} is empty.`);
    if (size > limits.maxImageMB * MB) throw new JobError(413, 'too_large', `A frame is larger than ${limits.maxImageMB} MB.`);
    const w = num(f.width); const h = num(f.height);
    if (!(w > 0 && h > 0)) throw bad('frames', `Frame ${i + 1}: width and height of the frame as measured (the pixels of the measurements).`);
    return { seq: Number.isInteger(f.seq) ? f.seq : null, time: typeof f.time === 'string' ? f.time.slice(0, 40) : null, width: w, height: h, url: data };
  });
  const measurements = b.measurements && typeof b.measurements === 'object' && !Array.isArray(b.measurements) ? b.measurements : null;
  if (!measurements) throw bad('measurements', 'measurements: the instrument\'s numbers for the newest frame (an object; an empty object when it measured nothing).');
  const think = b.think === undefined || b.think === null || b.think === false ? 'off' : (b.think === 'low' ? 'low' : (b.think === true ? 'on' : null));
  if (!think) throw bad('think', 'think: false, true or "low".');
  if (think !== 'off' && s.spec.thinking === 'off') throw bad('think', `The skill ${s.skill.name} never thinks.`);
  const text = typeof b.text === 'string' ? b.text.trim().slice(0, s.spec.values === 'model' ? 3000 : 1000) : '';
  return {
    turn: b.turn, frames, measurements, think, text,
    state: b.state && typeof b.state === 'object' && !Array.isArray(b.state) ? b.state : {},
    lastAction: b.last_action && typeof b.last_action === 'object' && !Array.isArray(b.last_action) ? b.last_action : null
  };
}

// Where the target is, in pixels of the newest frame.
function targetOf(t, spec) {
  const f = t.frames[t.frames.length - 1];
  const p = point(t.measurements[spec.target]);
  if (!p) return { x: f.width / 2, y: f.height / 2, from: 'the frame centre' };
  // fractions of the picture (0..1) or pixels
  const frac = p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1;
  return { x: frac ? p.x * f.width : p.x, y: frac ? p.y * f.height : p.y, from: spec.target };
}

// The offsets (target - measured point) for each moving action, in pixels.
function offsetsOf(t, spec) {
  const target = targetOf(t, spec);
  const out = {};
  for (const [action, measure] of Object.entries(spec.moves)) {
    const p = point(t.measurements[measure]);
    out[action] = p ? { dx: target.x - p.x, dy: target.y - p.y, from: measure } : null;
  }
  return { target, offsets: out };
}

// Plain JSON for the model: rounded numbers, no huge blobs.
function compact(v, depth = 0) {
  if (depth > 3) return undefined;
  if (typeof v === 'number') return Number.isFinite(v) ? round(v, 3) : undefined;
  if (typeof v === 'string') return v.slice(0, 200);
  if (typeof v === 'boolean' || v === null) return v;
  if (Array.isArray(v)) return v.slice(0, 20).map(x => compact(x, depth + 1));
  if (typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v).slice(0, 40)) { const c = compact(x, depth + 1); if (c !== undefined) out[k] = c; }
    return out;
  }
  return undefined;
}

const RULES = `You are the facility AI, deciding one step at a time for an instrument's live camera.
Each turn gives the newest frame (and sometimes the one before it) and the instrument's own measurements.
Rules:
- The positions are measured by the instrument. Use its numbers; never estimate positions from the picture yourself.
- Look at the frame to judge what the numbers cannot: is the feature visible, whole, saturated, round, sharp, or odd?
- Choose one action from the allowed list. For a moving action give "gain" from 0 to 1: the fraction of the measured
  offset to move now (1 = all of it, less when unsure or close). The system computes the step from the offset.
- "done": true only when the skill's goal is reached. Then the action is "none" and stop_reason "done".
- If the feature is not visible or the measurements look wrong, action "none" and stop_reason "not_visible".
- If the operator must act, action "none" and stop_reason "operator", and say what to do in "advice".
- "confidence" from 0 to 1. "observation": at most 12 words. "advice": empty ("") unless the operator must do
  something, then at most 20 words. Every word costs time: the instrument waits for this answer.
- Answer only with the JSON object.`;

// Rules when the model gives the numbers itself (values: model): it acts every turn, nobody else does.
const RULES_VALUES = `You are the facility AI, in charge of an instrument through its control program, one action per turn.
Each turn gives the newest frame (and sometimes the one before it), the instrument's readings and measurements, and
whether your last action was applied or refused, with the reason.
Rules:
- Nobody else acts. Choose a real action from the allowed list every turn, with its numbers in "dx" and "dy" (0 when
  the action takes none; "dy" is used only by the actions in limits.xy_actions) and "field" ("" unless the action
  needs one). An action with one number puts it in "dx": intensity_change +0.015 is dx 0.015, dy 0; exposure 100 ms
  is dx 100. A move of 0 does nothing and is refused.
- Use the instrument's measurements when it gives them (offsets_px is the measured move to the target, in pixels of
  this frame); otherwise judge from the frame.
- Keep within each action's limits (action_limits, max_step_px): an action outside them is refused and costs a turn.
  A px move longer than max_step_px is shortened to max_step_px, in the same direction.
- If your last action was refused, read the reason and choose differently.
- "reason": one line, at most 30 words, before the action is made: why this action, then "expect:" what the next
  frame should show. Example: "Valves closed, vacuum ready. expect: the beam on the screen."
- "risk": what could go wrong with this action, at most 15 words ("none" only for a harmless one). Required for the
  actions in limits.risk_actions: without it they are refused. The instrument logs the reason and the risk.
- Check what the reference says to check first. If a check fails (vacuum not ready, an error in the readings), do
  not act against it.
- Compare each new frame with what you expected; if it differs, find out why before going on.
- "done": true only when the skill's goal is reached; then stop_reason "done".
- Only if every action left would be unsafe (a check failed: vacuum not ready, an error in the readings) or the
  operator must do something by hand: stop_reason "operator", and say what is wrong and what to do in "advice".
- "confidence" from 0 to 1. "observation": at most 15 words. "advice": "" unless you stop for the operator.
- Answer only with the JSON object.`;

function messagesFor(s, t, geo) {
  const valuesMode = s.spec.values === 'model';
  const ref = valuesMode && s.skill.reference ? `\n\nReference: what each instrument action does, when to use it, what to check first, its risks and how to undo it.\n${s.skill.reference}` : '';
  const sys = `${dateLine(null)}\n\n${valuesMode ? RULES_VALUES : RULES}\n\nThe skill: ${s.skill.name}\n${s.skill.body}${ref}`;
  const msgs = [{ role: 'system', content: sys }];
  for (const h of s.turns.slice(-HISTORY)) {
    msgs.push({ role: 'user', content: `Turn ${h.turn} (frame not shown again): ${JSON.stringify(h.facts)}` });
    msgs.push({ role: 'assistant', content: JSON.stringify(h.reply) });
  }
  const allowed = (valuesMode ? modelActions(s.spec) : s.spec.actions).join(', ');
  const facts = {
    turn: t.turn,
    measurements: compact(t.measurements),
    state: compact(t.state),
    last_action: t.lastAction ? compact(t.lastAction) : null,
    target: { x: round(geo.target.x), y: round(geo.target.y), from: geo.target.from },
    offsets_px: Object.fromEntries(Object.entries(geo.offsets).map(([a, o]) => [a, o ? { dx: round(o.dx), dy: round(o.dy), distance: round(Math.hypot(o.dx, o.dy)), of: o.from } : null])),
    limits: valuesMode
      ? { max_step_px: s.spec.limits.max_step_px, steps_left: Math.max(0, s.spec.limits.max_steps - s.steps), action_limits: s.spec.action_limits, units: s.spec.units, xy_actions: s.spec.xy_actions, whole_steps_only: s.spec.integer_actions, risk_actions: s.spec.risk_actions, fields: s.spec.action_fields }
      : { done_px: s.spec.limits.done_px, max_step_px: s.spec.limits.max_step_px, steps_left: Math.max(0, s.spec.limits.max_steps - s.steps) },
    allowed_actions: allowed,
    ...(valuesMode && s.refused ? { your_last_action_refused_by_the_ai_layer: s.refused } : {}),
    ...(valuesMode && s.wobble ? { wobble: s.wobble } : {}),
    ...(t.text && !valuesMode ? { operator_note: t.text } : {})
  };
  const f = t.frames[t.frames.length - 1];
  const content = [];
  if (t.frames.length > 1) content.push({ type: 'text', text: 'The frame before:' }, { type: 'image_url', image_url: { url: t.frames[0].url } }, { type: 'text', text: 'The newest frame:' });
  content.push({ type: 'image_url', image_url: { url: f.url } });
  if (valuesMode && t.text) content.push({ type: 'text', text: `The instrument's readings now, and your last action (applied or refused):\n${t.text}` });
  content.push({ type: 'text', text: `Measurements and state of the newest frame (${f.width} x ${f.height} px):\n${JSON.stringify(facts)}\nAllowed actions: ${allowed}. Answer with the JSON object.` });
  msgs.push({ role: 'user', content });
  return { msgs, facts };
}

// The model's reply, checked and turned into the reply for the agent.
function finish(s, t, geo, raw) {
  let r;
  try { r = JSON.parse(raw); } catch (err) { r = null; }
  const f = t.frames[t.frames.length - 1];
  const out = {
    frame_id: f.seq, skill: s.skill.name, turn: t.turn, observation: '', advice: '',
    action: { type: 'none', dx: 0, dy: 0, units: 'px', gain: 0 }, confidence: 0, done: false, stop_reason: null
  };
  if (!r || typeof r !== 'object' || !r.action || typeof r.action !== 'object') {
    out.stop_reason = 'error';
    out.observation = 'The AI\'s reply could not be read.';
    return out;
  }
  out.observation = String(r.observation || '').replace(/\s+/g, ' ').trim().slice(0, 400);
  out.advice = String(r.advice || '').replace(/\s+/g, ' ').trim().slice(0, 400);
  out.confidence = Math.max(0, Math.min(1, num(r.confidence) ?? 0));
  const type = s.spec.actions.includes(r.action.type) ? r.action.type : null;
  if (!type) { out.stop_reason = 'error'; return out; }
  if (s.spec.values === 'model') return finishValues(s, r, type, out, t);
  const gain = Math.max(0, Math.min(1, num(r.action.gain) ?? 0));
  if (r.done === true || r.stop_reason === 'done') { out.done = true; out.stop_reason = 'done'; return out; }
  if (MODEL_STOPS.includes(r.stop_reason)) { out.stop_reason = r.stop_reason; return out; }
  if (type === 'stop') { out.action.type = 'stop'; out.stop_reason = 'operator'; return out; }
  if (type === 'none') return out;
  if (out.confidence < s.spec.min_confidence) { out.stop_reason = 'low_confidence'; return out; }
  const L = s.spec.limits;
  if (s.spec.moves[type] !== undefined) {
    const o = geo.offsets[type];
    if (!o) { out.stop_reason = 'not_visible'; out.observation = out.observation || `No ${s.spec.moves[type]} was measured.`; return out; }
    // Already within the done distance: no step and no advice (the model decides when the skill is done).
    if (Math.hypot(o.dx, o.dy) <= L.done_px) return out;
    // Advice moves nothing: the operator gets the whole offset, whatever the gain.
    if (isAdvice(type)) { out.action = { type, dx: round(o.dx, 2), dy: round(o.dy, 2), units: 'px', gain: 1 }; return out; }
    let dx = o.dx * gain; let dy = o.dy * gain;
    const len = Math.hypot(dx, dy);
    if (len > L.max_step_px) { dx *= L.max_step_px / len; dy *= L.max_step_px / len; }
    const step = Math.hypot(dx, dy);
    if (s.steps >= L.max_steps || s.moved + step > L.max_total_px) { out.stop_reason = 'limit'; return out; }
    out.action = { type, dx: round(dx, 2), dy: round(dy, 2), units: 'px', gain: round(gain, 2) };
    return out;
  }
  // an action that moves nothing measured (advice to the operator, for example)
  out.action = { type, dx: 0, dy: 0, units: 'px', gain: round(gain, 2) };
  return out;
}

// values: model. The model's own numbers, checked against the skill's hard limits: anything outside them is
// refused (action "none", "refused" with the reason; the next turn tells the model).
// The widest angle between the lines of two moves (0..90 degrees; opposite moves are on one line).
function widestAngle(moves) {
  let best = 0;
  for (let i = 0; i < moves.length; i++) {
    for (let j = i + 1; j < moves.length; j++) {
      const a = Math.atan2(moves[i].dy, moves[i].dx); const b = Math.atan2(moves[j].dy, moves[j].dx);
      let d = Math.abs(a - b) * 180 / Math.PI % 180;
      if (d > 90) d = 180 - d;
      best = Math.max(best, d);
    }
  }
  return best;
}

// done_check wobble: what the applied actions add up to now (the wobble action's sum, and the count of other
// moves, which start a new set of measurements), each turn's measured beam with it, and the results.
function wobbleState(s) {
  const c = s.spec.done_check;
  let offset = 0;
  const starts = [{ dx: 0, dy: 0 }]; // per set of measurements: the corrector move that started it
  for (const a of s.applied || []) {
    if (a.type === c.action) offset += a.dx;
    else if (a.type !== 'exposure') starts.push(a.type === c.corrector ? { dx: a.dx, dy: a.dy } : { dx: 0, dy: 0 });
  }
  return { offset, epoch: starts.length - 1, starts };
}
function noteWobble(s, t) {
  const c = s.spec.done_check;
  if (!c || c.kind !== 'wobble') return;
  const { offset, epoch } = wobbleState(s);
  const p = point(t.measurements.centroid);
  const radius = num(t.measurements.radius);
  s.obs = s.obs || [];
  s.obs.push({ turn: t.turn, offset, epoch, centre: p, radius: radius > 0 ? radius : null });
  if (s.obs.length > 200) s.obs.shift();
  s.wobble = wobbleSummary(s);
}
// The wobble's result in each set of measurements (newest last): the beam centres at +amplitude and -amplitude.
function wobbleResults(s) {
  const c = s.spec.done_check;
  const tol = c.amplitude * 0.3;
  const out = [];
  for (const epoch of [...new Set((s.obs || []).map(o => o.epoch))]) {
    const obs = s.obs.filter(o => o.epoch === epoch && o.centre && o.radius);
    const plus = obs.filter(o => Math.abs(o.offset - c.amplitude) <= tol).pop();
    const minus = obs.filter(o => Math.abs(o.offset + c.amplitude) <= tol).pop();
    if (!plus && !minus) continue;
    if (!plus || !minus) { out.push({ epoch, partial: plus ? 'plus' : 'minus' }); continue; }
    const dx = plus.centre.x - minus.centre.x;
    const dy = plus.centre.y - minus.centre.y;
    const width = plus.radius + minus.radius; // the mean diameter
    out.push({ epoch, dx, dy, plus_minus_dx_px: round(dx), plus_minus_dy_px: round(dy), distance_px: round(Math.hypot(dx, dy)), beam_width_px: round(width), percent_of_width: round(100 * Math.hypot(dx, dy) / width, 2) });
  }
  return out;
}
// How the corrector moves the wobble's centre difference (px per unit, a 2 x 2 matrix), from the measured
// differences before and after each corrector move; null until two moves in different directions are measured.
function correctorMap(starts, full) {
  let sxx = 0; let sxy = 0; let syy = 0; let ax = 0; let ay = 0; let bx = 0; let by = 0;
  for (let i = 1; i < full.length; i++) {
    const m = { dx: 0, dy: 0 };
    for (let e = full[i - 1].epoch + 1; e <= full[i].epoch; e++) { m.dx += starts[e].dx; m.dy += starts[e].dy; }
    if (!m.dx && !m.dy) continue;
    const ddx = full[i].dx - full[i - 1].dx;
    const ddy = full[i].dy - full[i - 1].dy;
    sxx += m.dx * m.dx; sxy += m.dx * m.dy; syy += m.dy * m.dy;
    ax += ddx * m.dx; ay += ddx * m.dy; bx += ddy * m.dx; by += ddy * m.dy;
  }
  const det = sxx * syy - sxy * sxy;
  if (!(det > 0.05 * (sxx + syy) ** 2)) return null;
  // J = [[ax, ay], [bx, by]] * inverse([[sxx, sxy], [sxy, syy]])
  const i11 = syy / det; const i12 = -sxy / det; const i22 = sxx / det;
  return [[ax * i11 + ay * i12, ax * i12 + ay * i22], [bx * i11 + by * i12, bx * i12 + by * i22]];
}
function wobbleSummary(s) {
  const c = s.spec.done_check;
  const { offset, epoch, starts } = wobbleState(s);
  const results = wobbleResults(s);
  const full = results.filter(x => !x.partial);
  const cur = results.find(x => x.epoch === epoch) || null;
  const now = cur && !cur.partial ? cur : null;
  const within = now ? now.percent_of_width <= c.percent : false;
  const back = Math.abs(offset) <= c.amplitude * 0.3;
  const step = (to) => round(Math.max(-c.amplitude, Math.min(c.amplitude, to - offset)), 4);
  const show = x => ({ plus_minus_dx_px: x.plus_minus_dx_px, plus_minus_dy_px: x.plus_minus_dy_px, distance_px: x.distance_px, beam_width_px: x.beam_width_px, percent_of_width: x.percent_of_width });
  let next;
  const act = (type, dx, dy, why) => ({ action: { type, dx, dy }, why });
  if (now && within) {
    next = back ? { action: 'done', why: 'the centres are within the limit and the intensity is back at its start' } : act(c.action, step(0), 0, 'back to the start; then done');
  } else if (now && c.corrector) {
    const J = correctorMap(starts, full);
    const tem = TEM_ACTIONS[c.corrector] || {};
    let m;
    let how;
    if (J) {
      const det = J[0][0] * J[1][1] - J[0][1] * J[1][0];
      m = { dx: -(J[1][1] * now.dx - J[0][1] * now.dy) / det, dy: -(-J[1][0] * now.dx + J[0][0] * now.dy) / det };
      how = 'from the measured effect of your earlier moves';
    } else {
      const tried = full.length > 1 ? starts.slice(full[0].epoch + 1).filter(x => x.dx || x.dy) : [];
      const t1 = tried[0];
      m = !t1 ? { dx: 2, dy: 0 } : (Math.abs(t1.dx) >= Math.abs(t1.dy) ? { dx: 0, dy: 2 } : { dx: 2, dy: 0 });
      how = 'a trial move: the direction is learnt from two trial moves in different directions';
    }
    const len = Math.hypot(m.dx, m.dy);
    // within the step and session limits, a little short of them so that rounding never passes them
    const maxLen = 0.98 * Math.min(tem.step || Infinity, tem.session ? tem.session - (s.applied || []).filter(a => a.type === c.corrector).reduce((n, a) => n + Math.hypot(a.dx, a.dy), 0) : Infinity);
    if (len > maxLen) { m.dx *= maxLen / len; m.dy *= maxLen / len; }
    next = act(c.corrector, round(m.dx, 2), round(m.dy, 2), how);
  } else if (!now) {
    const need = !cur ? (offset >= 0 ? c.amplitude : -c.amplitude) : (cur.partial === 'plus' ? -c.amplitude : c.amplitude);
    next = act(c.action, step(need), 0, `towards ${need > 0 ? '+' : ''}${need}, the end not measured yet since your last move`);
  } else {
    next = { action: null, why: 'a move that brings the two centres together' };
  }
  const measured = !cur ? 'neither end measured since your last move' : (cur.partial ? `only the ${cur.partial === 'plus' ? `+${c.amplitude}` : `-${c.amplitude}`} end measured since your last move` : null);
  return {
    next,
    [`${c.action}_sum_now`]: round(offset, 4),
    back_at_start: back,
    since_your_last_move: now ? { ...show(now), within } : measured,
    earlier: full.filter(x => x.epoch !== epoch).slice(-3).map(show),
    done_needs: `a wobble since your last move with the centres within ${c.percent} % of the width, and ${c.action} back at its start`
  };
}

// A wobble step that leaves the wobble's range, or heads for an end already measured since the last move while the
// other end is not: the reason it is refused, or null.
function wobbleStepRefused(s, type, dx) {
  const c = s.spec.done_check;
  if (!c || c.kind !== 'wobble' || type !== c.action) return null;
  const { offset, epoch } = wobbleState(s);
  const tol = c.amplitude * 0.3;
  const to = offset + dx;
  if (Math.abs(to) > c.amplitude + tol) return `${type} dx ${dx} would take the wobble to ${round(to, 4)}; it stays between -${c.amplitude} and +${c.amplitude}. Do wobble.next.action.`;
  const cur = wobbleResults(s).find(x => x.epoch === epoch);
  if (cur && cur.partial && (cur.partial === 'plus' ? dx > 0 : dx < 0)) return `the ${cur.partial === 'plus' ? '+' : '-'}${c.amplitude} end is already measured since your last move; go towards the other end (${type} dx ${cur.partial === 'plus' ? '-' : '+'}${c.amplitude}). Do wobble.next.action.`;
  return null;
}

function finishValues(s, r, type, out, t) {
  s.refused = null;
  s.applied = s.applied || [];
  // One line for the instrument's log: the reason, then the risk.
  const reason = String(r.reason || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  const risk = String(r.risk || '').replace(/\s+/g, ' ').trim().replace(/^risk\s*:\s*/i, '').slice(0, 200);
  const noRisk = !risk || /^(none|no risk|n\/a|-)\b/i.test(risk);
  out.reason = noRisk || /\brisk\s*:/i.test(reason) ? reason : `${reason} risk: ${risk}`;
  out.risk = noRisk ? '' : risk;
  const refuse = (reason) => {
    s.refused = { type: r.done === true || r.stop_reason === 'done' ? 'done' : type, dx: r.action.dx, dy: r.action.dy, ...(r.action.field ? { field: r.action.field } : {}), reason };
    out.refused = s.refused;
    out.observation = `${out.observation ? `${out.observation} ` : ''}Refused: ${reason}`.slice(0, 400);
    return out;
  };
  if (r.done === true || r.stop_reason === 'done') {
    const c = s.spec.done_check;
    if (c && c.kind === 'wobble') {
      const w = wobbleSummary(s);
      const now = typeof w.since_your_last_move === 'object' ? w.since_your_last_move : null;
      if (!now) return refuse(`not done yet: no wobble measured since your last move (frames at +${c.amplitude} and -${c.amplitude} with the beam's centroid and radius).`);
      if (!now.within) return refuse(`not done yet: the centres are ${now.percent_of_width} % of the width apart (at most ${c.percent} %).`);
      if (!w.back_at_start) return refuse(`not done yet: ${c.action} is ${w[`${c.action}_sum_now`]} from its start; bring it back first.`);
    } else if (c) {
      const moves = s.applied.filter(a => a.type === c.action && (a.dx || a.dy));
      const angle = widestAngle(moves);
      if (moves.length < c.moves || angle < c.degrees) {
        return refuse(`not done yet: ${moves.length} ${c.action} move${moves.length === 1 ? '' : 's'} applied (at least ${c.moves} needed), the widest angle between their directions is ${round(angle)} degrees (at least ${c.degrees} needed).`);
      }
    }
    out.done = true; out.stop_reason = 'done'; return out;
  }
  // The model stops for the operator: nothing moves, and the advice says why and what to do.
  if (r.stop_reason === 'operator') {
    out.stop_reason = 'operator';
    if (!out.advice) out.advice = out.reason || out.observation || 'The AI stopped: the operator must check the instrument.';
    return out;
  }
  if (type === 'none' || type === 'stop') { out.stop_reason = 'error'; out.observation = out.observation || 'No action was chosen.'; return out; }
  if (!reason) return refuse(`${type} needs a one-line reason: why, and what you expect to see.`);
  if (s.spec.risk_actions.includes(type) && noRisk && !/\brisk\s*:/i.test(reason)) return refuse(`${type} is a risky action: "risk" must say what could go wrong.`);
  // Hard checks that hold whatever the model says.
  const needs = TEM_ACTIONS[type] && TEM_ACTIONS[type].needs;
  const notReady = needs === 'vacuum' && t ? vacuumNotReady(t) : null;
  if (notReady) return refuse(`${type} while the column vacuum is not ready (${notReady}): never open the valves then. Stop for the operator.`);
  const L = s.spec.limits;
  if (s.steps >= L.max_steps) { out.stop_reason = 'limit'; out.observation = `The limit of ${L.max_steps} actions is reached.`; return out; }
  const unit = s.spec.units[type] || null;
  let dx = unit ? num(r.action.dx) : 0;
  let dy = unit && s.spec.xy_actions.includes(type) ? num(r.action.dy) : 0;
  const field = typeof r.action.field === 'string' ? r.action.field : '';
  const xy = s.spec.xy_actions.includes(type);
  if (dx === null || dy === null) return refuse(`${type} needs numbers in dx and dy.`);
  if (s.spec.integer_actions.includes(type) && !Number.isInteger(dx)) return refuse(`${type} takes whole steps only (dx ${dx}).`);
  if (unit && dx === 0 && dy === 0 && !/_set$/.test(type)) return refuse(`${type} with dx 0${xy ? ' and dy 0' : ''} does nothing: put the change in dx${xy ? ' and dy' : ''}.`);
  const lim = s.spec.action_limits[type];
  if (lim) {
    for (const [k, v] of xy ? [['dx', dx], ['dy', dy]] : [['dx', dx]]) {
      if (v < lim.min || v > lim.max) return refuse(`${type} ${k} ${v} is outside ${lim.min} to ${lim.max}${unit ? ` ${unit}` : ''}.`);
    }
  }
  const badWobble = wobbleStepRefused(s, type, dx);
  if (badWobble) return refuse(badWobble);
  // A px move longer than max_step_px is shortened to it, in the same direction (the measured offset is often longer).
  let shortened = null;
  const tem = TEM_ACTIONS[type];
  if (tem && tem.step && Math.hypot(dx, dy) > tem.step + 1e-9) return refuse(`${type} of ${round(Math.hypot(dx, dy), 2)} ${unit} is more than ${tem.step} ${unit} in one move.`);
  if (tem && tem.session) {
    const used = (s.applied || []).filter(a => a.type === type).reduce((sum, a) => sum + Math.hypot(a.dx, a.dy), 0);
    if (used + Math.hypot(dx, dy) > tem.session + 1e-9) return refuse(`${type}: ${round(used, 2)} ${unit} were moved in this session already; this move would pass the session's limit of ${tem.session} ${unit}.`);
  }
  if (unit === 'px' && Math.hypot(dx, dy) > L.max_step_px) {
    const k = L.max_step_px / Math.hypot(dx, dy);
    shortened = { dx, dy };
    dx = round(dx * k, 2); dy = round(dy * k, 2);
  }
  const allowedFields = s.spec.action_fields[type];
  if (allowedFields && !allowedFields.includes(field)) return refuse(`${type} needs field ${allowedFields.join(', ')}.`);
  if (!unit) { dx = 0; dy = 0; }
  out.action = { type, dx, dy, units: unit || '', gain: 1, ...(allowedFields ? { field } : {}) };
  if (shortened) {
    out.shortened_from = shortened;
    out.observation = `${out.observation ? `${out.observation} ` : ''}Shortened to ${L.max_step_px} px (asked ${round(Math.hypot(shortened.dx, shortened.dy))} px).`.slice(0, 400);
  }
  s.applied.push({ type, dx, dy });
  if (s.applied.length > 1000) s.applied.shift();
  return out;
}

async function turn(coreApi, req) {
  poolRef = coreApi.pool;
  return runTurn(coreApi, find(req), req.body && typeof req.body === 'object' ? req.body : {});
}

// One turn of session `s` (a live session, or the benchmark's one-turn session).
async function runTurn(coreApi, s, input) {
  if (s.busy) throw new JobError(409, 'turn_busy', 'The last turn of this session is still being answered.');
  s.busy = true;
  s.lastAt = Date.now();
  const startedAt = Date.now();
  const log = { session: s.id, event: 'turn', service: s.service, userId: s.user.id, operator: s.operator, instrument: s.instrument, skill: s.skill.name };
  try {
    const limits = await getLimits(coreApi.pool);
    const t = parseTurn(input, s, limits);
    Object.assign(log, { turn: t.turn, think: t.think, frameSeq: t.frames[t.frames.length - 1].seq, frames: t.frames.length });
    if (gens.held()) throw new JobError(503, 'busy', 'The AI model is being changed.', { retry_after_s: 60, reason: 'switching' });
    if (Date.now() - s.ready.at > READY_EVERY_MS) {
      try { s.ready = { o: await requireReady(coreApi), at: Date.now() }; } catch (err) {
        throw new JobError(503, 'busy', 'The AI is not ready.', { retry_after_s: 60, reason: err.code || 'not_ready' });
      }
    }
    const o = s.ready.o;
    s.keyword = o.keyword;
    log.keyword = o.keyword;
    const caps = o.model ? o.model.capabilities : [];
    if (!caps.includes('vision')) throw new JobError(409, 'model_unavailable', `The loaded model (${o.keyword}) cannot read images.`, { loaded: o.keyword });

    // The operator's note is what a person typed: the guard reads it, as in the chat.
    const sset = await safety.getSettings(coreApi.pool);
    const pol = safety.policy(sset, s.level);
    if (pol.guard && t.text) {
      const g = await safety.guard(o.cfg, [{ role: 'user', content: t.text }]);
      if (g.configured && g.ok && (safety.isUnsafe(g) || safety.isSelfHarm(g))) throw new JobError(422, 'guard_refused', 'The safety check refused the operator\'s note.');
    }

    // A step counts toward the limits only once applied: the agent's last_action says when it
    // refused or could not make the last one (applied: false), and that step is given back.
    if (s.pending !== null && s.pending !== undefined && t.lastAction && t.lastAction.applied === false) {
      s.steps = Math.max(0, s.steps - 1);
      s.moved = Math.max(0, s.moved - s.pending);
      if (s.spec.values === 'model' && s.applied && s.applied.length) s.applied.pop();
    }
    s.pending = null;
    noteWobble(s, t);
    const geo = offsetsOf(t, s.spec);
    const { msgs, facts } = messagesFor(s, t, geo);
    const body = {
      model: o.vllm.modelId, messages: msgs, max_tokens: t.think === 'off' ? 400 : 6000, temperature: t.think === 'off' ? 0.2 : 0.6,
      ...(s.spec.reply_form === 'regex'
        ? { structured_outputs: { regex: replyPattern(s.spec) } }
        : { response_format: { type: 'json_schema', json_schema: { name: 'live_reply', schema: replySchema(s.spec), strict: true } } })
    };
    if (caps.includes('thinking')) {
      body.chat_template_kwargs = t.think === 'off' ? { enable_thinking: false } : (t.think === 'low' ? { enable_thinking: true, reasoning_effort: 'low' } : { enable_thinking: true });
    }
    const sizing = sizeCheckOf(s.spec, t); // measured while the model answers
    const deadline = t.think === 'off' ? s.spec.deadline_s : THINK_DEADLINE_S;
    s.abort = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; s.abort.abort(); }, deadline * 1000);
    let text = '';
    let firstAt = null;
    try {
      await vllm.streamChat(o.cfg, body, {
        signal: s.abort.signal,
        onDelta: (d) => { if ((d.content || d.reasoning) && !firstAt) firstAt = Date.now(); if (d.content) text += d.content; },
        onUsage: (u) => { log.tokensIn = u.prompt_tokens; log.tokensOut = u.completion_tokens; }
      });
    } catch (err) {
      if (timedOut) {
        const f = t.frames[t.frames.length - 1];
        s.lastTurn = t.turn;
        log.status = 'timeout';
        return { frame_id: f.seq, skill: s.skill.name, turn: t.turn, observation: 'The AI took too long for this frame.', advice: '', action: { type: 'none', dx: 0, dy: 0, units: 'px', gain: 0 }, confidence: 0, done: false, stop_reason: 'timeout', model: o.keyword, latency_ms: Date.now() - startedAt };
      }
      throw new JobError(502, 'model_error', err.vllmStatus === 400 ? 'The model refused this turn (a bad image, or too long).' : 'The AI could not be reached.');
    } finally {
      clearTimeout(timer);
      s.abort = null;
      log.firstTokenMs = firstAt ? firstAt - startedAt : null;
    }
    const at = text.indexOf('</think>');
    if (at >= 0) text = text.slice(at + 8);
    const reply = finish(s, t, geo, text.trim());
    // The hard size check: the picture does not match the measurements, so nothing moves, whatever the model said.
    const size = await sizing;
    if (size && size.mismatch) {
      reply.action = { type: 'none', dx: 0, dy: 0, units: 'px', gain: 0 };
      reply.done = false;
      reply.stop_reason = 'not_visible';
      reply.observation = `The picture does not match the measurements: its bright area has a radius of about ${size.seen} px, the measured ${size.name}${size.state ? ` (${size.state})` : ''} is ${size.measured} px.`;
      reply.advice = 'Check that the measurements and the state belong to this frame.';
      log.code = 'size_mismatch';
    }
    if (pol.guard && (reply.observation || reply.advice || reply.reason)) {
      const g = await safety.guard(o.cfg, [{ role: 'user', content: t.text || '(live camera turn)' }, { role: 'assistant', content: `${reply.observation}\n${reply.reason || ''}\n${reply.advice}` }]);
      if (g.configured && g.ok && safety.isUnsafe(g)) { reply.observation = ''; reply.advice = ''; if (reply.reason !== undefined) reply.reason = ''; reply.action = { type: 'none', dx: 0, dy: 0, units: 'px', gain: 0 }; reply.stop_reason = 'error'; }
    }
    // Moving actions count once issued; the agent's last_action says if it refused one.
    if (s.spec.values === 'model' ? !['none', 'stop'].includes(reply.action.type) : ((reply.action.dx || reply.action.dy) && !isAdvice(reply.action.type))) {
      s.pending = reply.action.units === 'px' || s.spec.values !== 'model' ? Math.hypot(reply.action.dx, reply.action.dy) : 0;
      s.steps += 1;
      s.moved += s.pending;
    }
    s.lastTurn = t.turn;
    s.turns.push({ turn: t.turn, facts, reply: { observation: reply.observation, ...(reply.reason !== undefined ? { reason: reply.reason } : {}), action: reply.action, confidence: reply.confidence, done: reply.done, stop_reason: reply.stop_reason } });
    if (s.turns.length > HISTORY) s.turns.splice(0, s.turns.length - HISTORY);
    Object.assign(log, { actionType: reply.action.type, dx: reply.action.dx, dy: reply.action.dy, gain: reply.action.gain, confidence: reply.confidence, done: reply.done, stopReason: reply.stop_reason, status: 'ok' });
    return { ...reply, model: o.keyword, latency_ms: Date.now() - startedAt };
  } catch (err) {
    log.status = 'failed';
    log.code = err.code || 'internal';
    throw err;
  } finally {
    s.busy = false;
    s.lastAt = Date.now();
    log.ms = Date.now() - startedAt;
    if (log.turn !== undefined && !s.bench) logRow(log);
  }
}

// A one-turn session for the benchmark (lib/liveBench.js): never stored, never logged per turn.
async function benchSession(coreApi, user, level, skillName) {
  poolRef = coreApi.pool;
  const skill = await liveSkill(coreApi.pool, level, skillName);
  const o = await requireReady(coreApi);
  return {
    id: randomUUID(), service: 'benchmark', user: { id: user.id, username: user.username }, level, operator: null, instrument: 'benchmark',
    skill, spec: skill.spec, keyword: o.keyword, ready: { o, at: Date.now() }, createdAt: Date.now(), lastAt: Date.now(),
    turns: [], lastTurn: 0, steps: 0, moved: 0, busy: false, bench: true
  };
}

module.exports = { open, turn, runTurn, noteWobble, benchSession, liveSkill, get, close, specOf, replySchema, replyPattern, messagesFor, sizeCheckOf, finish, offsetsOf, logRow, setPool: (p) => { poolRef = p; }, STOP_REASONS, IMAGE_RE, REF_RE, USERNAME_RE, THINK_DEADLINE_S, _sessions: sessions };
