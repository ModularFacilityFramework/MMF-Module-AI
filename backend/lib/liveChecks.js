// Measured checks for TemControl live skills (values: model): what the module itself measures from TemControl's
// per-frame readings, the plan it gives the model each turn ("measured": the numbers and the next action), and the
// hard refusals (done before the goal is measured, unsafe steps). lib/live.js calls these.
//
// TemControl's measurements, each turn (px of the live picture): picture_width, picture_height; centroid {x, y},
// radius and target {x, y} only when a beam is fitted (no centroid: no beam); ellipse {x, y, a, b, angle_rad} (a, b
// semi-axes); camera_max (0..4095); optional spot_size, exposure_ms. Percentages are of picture_width (the frame's
// width when TemControl sends none). The older major_axis, minor_axis (full lengths) and axis_angle (degrees) and
// screen_centre are still read.
//
// done_check forms handled here (the skill's frontmatter):
//   centred_whole 2                  beam-centre: the beam fitted with its whole edge inside the picture and its
//                                    centre within 2 % of the width of the target.
//   spread_centred 40 2 c2_aperture_move
//                                    c2-centring (TUI "Aperture centering"): in one round (since the last corrector
//                                    move) the focused beam (passed both ways, smallest) centred within 2 %, then, with
//                                    no beam_shift since, the beam spread to 40 % (+-5) of the width within 2 %.
//   round_through_focus 1.1 stigmator_change Condenser 0.01
//                                    condenser-stigmation: since the last stigmator move, long/short axis below 1.1
//                                    just under, at and just over focus (focus -+ 0.01), then intensity within 0.02.
//   gun_tilt_best 50 0.001           gun-tilt: the beam about 50 % (+-15) of the width and centred within 5 %, and at
//                                    the brightest gun tilt measured (camera_max below 4000), a step of 0.001 either
//                                    way in x and in y measured dimmer, with nothing else changed in between.
//   gun_shift_stable 2 9 3           gun-shift: since the last gun_shift_change, the beam centred within 2 % at spot 9
//                                    and then within 2 % of that place at spot 3, no beam_shift in between, and the
//                                    spot size back where it started (when known; else not 3).
//   aperture_centred 1 objective_aperture_move
//                                    objective-aperture: in Diffraction with the aperture in, the shadow's centre
//                                    (aperture_shadow {x, y, radius}, when TemControl sends it) within 1 % of the width
//                                    of the central beam (centroid) since the last aperture move; then retracted and
//                                    projector_mode Imaging last. Without aperture_shadow only the last two are checked.
//   last projector_mode Imaging, objective_aperture_retract
//                                    done only when the last projector_mode is Imaging and, of insert and retract, the
//                                    last was retract.
// Rails for every skill: projector_mode Diffraction only with the exposure known to be at most
// SAFE_DIFFRACTION_EXPOSURE_MS and no exposure above it while in Diffraction; gun tilt and shift within their net
// limits since the start or the last gun_restore; no beam_shift at spot size 3 in gun-shift.
const { TEM_ACTIONS } = require('./temActions');

const SAFE_DIFFRACTION_EXPOSURE_MS = TEM_ACTIONS.projector_mode.safe.Diffraction.exposure_max_ms;
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const round = (v, n = 1) => Math.round(v * 10 ** n) / 10 ** n;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
function point(v) {
  if (v && typeof v === 'object' && num(v.x) !== null && num(v.y) !== null) return { x: v.x, y: v.y };
  if (Array.isArray(v) && num(v[0]) !== null && num(v[1]) !== null) return { x: v[0], y: v[1] };
  return null;
}

// ---- parsing ------------------------------------------------------------------------------------------
function parse(text, { actions, xyActions, actionFields }) {
  const s = String(text || '').trim();
  let m = /^centred_whole\s+([0-9.]+)$/.exec(s);
  if (m) {
    if (!(Number(m[1]) > 0 && Number(m[1]) <= 20) || !actions.includes('beam_shift')) throw new Error('done_check: centred_whole <tolerance % of the width>, with beam_shift among the actions.');
    return { kind: 'centred_whole', percent: Number(m[1]) };
  }
  m = /^gun_tilt_best\s+([0-9.]+)\s+([0-9.]+)$/.exec(s);
  if (m) {
    if (!(Number(m[1]) >= 10 && Number(m[1]) <= 90) || !(Number(m[2]) > 0 && Number(m[2]) <= 0.005) || !actions.includes('gun_tilt_change')) throw new Error('done_check: gun_tilt_best <beam size % of the width> <tilt step, at most 0.005>, with gun_tilt_change among the actions.');
    return { kind: 'gun_tilt_best', size: Number(m[1]), step: Number(m[2]) };
  }
  m = /^gun_shift_stable\s+([0-9.]+)\s+([0-9]+)\s+([0-9]+)$/.exec(s);
  if (m) {
    if (!(Number(m[1]) > 0 && Number(m[1]) <= 20) || !['gun_shift_change', 'spot_size_set', 'beam_shift'].every(a => actions.includes(a))) throw new Error('done_check: gun_shift_stable <tolerance %> <reference spot> <test spot>, with gun_shift_change, spot_size_set and beam_shift among the actions.');
    return { kind: 'gun_shift_stable', percent: Number(m[1]), ref: Number(m[2]), test: Number(m[3]), corrector: 'gun_shift_change' };
  }
  m = /^aperture_centred\s+([0-9.]+)\s+([a-z][a-z0-9_]*)$/.exec(s);
  if (m) {
    const stem = m[2].replace(/_move$/, '');
    if (!(Number(m[1]) > 0 && Number(m[1]) <= 10) || !/_move$/.test(m[2]) || ![m[2], `${stem}_insert`, `${stem}_retract`, 'projector_mode'].every(a => actions.includes(a))) throw new Error('done_check: aperture_centred <tolerance %> <x_move>, with <x>_insert, <x>_retract and projector_mode among the actions.');
    return { kind: 'aperture_centred', percent: Number(m[1]), corrector: m[2], insert: `${stem}_insert`, retract: `${stem}_retract` };
  }
  m = /^spread_centred\s+([0-9.]+)\s+([0-9.]+)\s+([a-z][a-z0-9_]*)$/.exec(s);
  if (m) {
    if (!(Number(m[1]) > 5 && Number(m[1]) < 95) || !(Number(m[2]) > 0 && Number(m[2]) <= 20) || !actions.includes(m[3]) || !xyActions.includes(m[3]) || !actions.includes('intensity_change') || !actions.includes('beam_shift')) {
      throw new Error('done_check: spread_centred <spread % of the frame width> <tolerance %> <xy corrector action>, with intensity_change and beam_shift among the actions.');
    }
    return { kind: 'spread_centred', spread: Number(m[1]), percent: Number(m[2]), corrector: m[3] };
  }
  m = /^round_through_focus\s+([0-9.]+)\s+([a-z][a-z0-9_]*)(?:\s+([A-Za-z]+))?\s+([0-9.]+)$/.exec(s);
  if (m) {
    const field = m[3] || '';
    if (!(Number(m[1]) > 1 && Number(m[1]) < 2) || !actions.includes(m[2]) || !xyActions.includes(m[2]) || !actions.includes('intensity_change') || (field && !(actionFields[m[2]] || []).includes(field)) || !(Number(m[4]) > 0 && Number(m[4]) <= 0.05)) {
      throw new Error('done_check: round_through_focus <largest long/short axis ratio, e.g. 1.1> <xy corrector action> [its field] <intensity offset of under and over focus, e.g. 0.01>, with intensity_change among the actions.');
    }
    return { kind: 'round_through_focus', ratio: Number(m[1]), corrector: m[2], field, offset: Number(m[4]) };
  }
  m = /^last\s+(.+)$/.exec(s);
  if (m) {
    const conds = m[1].split(',').map(x => x.trim()).filter(Boolean).map((part) => {
      const q = /^([a-z][a-z0-9_]*)(?:\s+([A-Za-z]+))?$/.exec(part);
      if (!q || !actions.includes(q[1])) return null;
      if (q[2]) return (actionFields[q[1]] || []).includes(q[2]) ? { action: q[1], field: q[2] } : null;
      const pair = q[1].endsWith('_retract') ? q[1].replace(/_retract$/, '_insert') : (q[1].endsWith('_insert') ? q[1].replace(/_insert$/, '_retract') : null);
      return pair && actions.includes(pair) ? { action: q[1], of: [q[1], pair] } : null;
    });
    if (!conds.length || conds.some(x => !x)) throw new Error('done_check: last <action> <field value>[, <x>_retract or <x>_insert], e.g. "last projector_mode Imaging, objective_aperture_retract".');
    return { kind: 'last', conds };
  }
  return null;
}
const KINDS = ['aperture_centred', 'centred_whole', 'spread_centred', 'round_through_focus', 'gun_tilt_best', 'gun_shift_stable', 'last'];
const handles = c => !!c && KINDS.includes(c.kind);

// ---- what has been applied ------------------------------------------------------------------------------
const sumOf = (applied, type, upTo = applied.length) => applied.slice(0, upTo).filter(a => a.type === type).reduce((n, a) => n + a.dx, 0);
const lastIndex = (applied, type) => { for (let i = applied.length - 1; i >= 0; i--) if (applied[i].type === type) return i; return -1; };
function projectorMode(applied) {
  const i = lastIndex(applied, 'projector_mode');
  return i < 0 ? null : applied[i].field;
}
function spotNow(s, t) {
  const i = lastIndex(s.applied || [], 'spot_size_set');
  if (i >= 0) return s.applied[i].dx;
  if (s.startSpot !== undefined && s.startSpot !== null) return s.startSpot;
  for (const src of [t && t.measurements, t && t.state]) { const v = src && num(src.spot_size); if (v !== null) return v; }
  return null;
}
// dx and dy of `type` added up since the start or the last gun_restore
function netOf(applied, type) {
  const from = lastIndex(applied, 'gun_restore') + 1;
  return applied.slice(from).filter(a => a.type === type).reduce((n, a) => ({ x: n.x + a.dx, y: n.y + a.dy }), { x: 0, y: 0 });
}
function exposureKnown(s, t) {
  const i = lastIndex(s.applied || [], 'exposure');
  if (i >= 0) return s.applied[i].dx;
  for (const src of [t && t.measurements, t && t.state]) {
    const v = src && num(src.exposure_ms);
    if (v !== null) return v;
  }
  return null;
}

// ---- observations ------------------------------------------------------------------------------------
function observe(s, t) {
  const c = s.spec.done_check;
  if (!handles(c)) return;
  const f = t.frames[t.frames.length - 1];
  const m = t.measurements || {};
  const W = num(m.picture_width) > 0 ? m.picture_width : f.width;
  const H = num(m.picture_height) > 0 ? m.picture_height : f.height;
  const centre = point(m.centroid);
  const radius = num(m.radius);
  const tgt = point(m.target) || point(m.screen_centre);
  const frac = tgt && tgt.x >= 0 && tgt.x <= 1 && tgt.y >= 0 && tgt.y <= 1;
  const target = tgt ? { x: frac ? tgt.x * W : tgt.x, y: frac ? tgt.y * H : tgt.y } : { x: W / 2, y: H / 2 };
  const applied = s.applied || [];
  // the spot size at the start: from the first frame that gives it, before any spot_size_set
  if ((s.startSpot === undefined || s.startSpot === null) && lastIndex(applied, 'spot_size_set') < 0) {
    s.startSpot = null;
    for (const src of [m, t.state]) { const v = src && num(src.spot_size); if (v !== null && s.startSpot === null) s.startSpot = v; }
  }
  // conditions: everything but the gun tilt (a new set of brightness readings after any other change)
  const conditions = applied.filter(a => !['gun_tilt_change', 'none', 'stop'].includes(a.type)).length;
  const tilt = netOf(applied, 'gun_tilt_change');
  const o = { turn: t.turn, n: applied.length, int: sumOf(applied, 'intensity_change'), focus: sumOf(applied, 'focus_change'), mode: projectorMode(applied), spot: spotNow(s, t), conditions, tilt, w: W, h: H, max: num(m.camera_max), beam: !!(centre && radius > 0) };
  const sh = point(m.aperture_shadow);
  if (sh) o.shadow = { x: sh.x, y: sh.y, r: num(m.aperture_shadow.radius) };
  const ap = s.spec && s.spec.done_check && s.spec.done_check.kind === 'aperture_centred' ? s.spec.done_check : null;
  if (ap) { const i = Math.max(lastIndex(applied, ap.insert), lastIndex(applied, ap.retract)); o.inserted = i >= 0 && applied[i].type === ap.insert; }
  if (o.beam) {
    o.r = radius;
    o.diam = 200 * radius / W;                              // % of the picture width
    o.c = centre;
    o.off = { x: centre.x - target.x, y: centre.y - target.y };
    o.offPct = 100 * Math.hypot(o.off.x, o.off.y) / W;
    o.whole = centre.x - radius >= 0.005 * W && centre.x + radius <= 0.995 * W && centre.y - radius >= 0.005 * H && centre.y + radius <= 0.995 * H;
    const e = m.ellipse && typeof m.ellipse === 'object' ? m.ellipse : null;
    if (e && num(e.a) > 0 && num(e.b) > 0) {
      const along = e.a >= e.b ? 0 : 90;                    // angle_rad is the a axis
      o.maj = 2 * Math.max(e.a, e.b); o.min = 2 * Math.min(e.a, e.b); o.ratio = o.maj / o.min;
      o.ang = num(e.angle_rad) === null ? null : ((e.angle_rad * 180 / Math.PI + along) % 180 + 180) % 180;
    } else {
      const maj = num(m.major_axis); const mnr = num(m.minor_axis); const ang = num(m.axis_angle);
      if (maj > 0 && mnr > 0) { o.maj = Math.max(maj, mnr); o.min = Math.min(maj, mnr); o.ratio = o.maj / o.min; o.ang = ang; }
    }
  }
  s._t = t;
  s.obs = s.obs || [];
  s.obs.push(o);
  if (s.obs.length > 300) s.obs.shift();
  s.track = facts(s, o);
}

// Pairs of observations with only corrector moves between them, both of the same kind (sameKind), for the
// corrector's effect: J (2 x 2, change of the error vector per unit of the move) by least squares; null until two
// moves in clearly different directions are measured.
function correctorMap(s, c, errorOf, sameKind) {
  const obs = (s.obs || []).filter(o => o.beam && errorOf(o));
  let sxx = 0; let sxy = 0; let syy = 0; let ax = 0; let ay = 0; let bx = 0; let by = 0;
  for (let i = 1; i < obs.length; i++) {
    const a = obs[i - 1]; const b = obs[i];
    const between = s.applied.slice(a.n, b.n);
    if (!between.length || between.some(x => x.type !== c.corrector) || !sameKind(a, b)) continue;
    const m = between.reduce((acc, x) => ({ dx: acc.dx + x.dx, dy: acc.dy + x.dy }), { dx: 0, dy: 0 });
    const ea = errorOf(a); const eb = errorOf(b);
    const ddx = eb.x - ea.x; const ddy = eb.y - ea.y;
    sxx += m.dx * m.dx; sxy += m.dx * m.dy; syy += m.dy * m.dy;
    ax += ddx * m.dx; ay += ddx * m.dy; bx += ddy * m.dx; by += ddy * m.dy;
  }
  const det = sxx * syy - sxy * sxy;
  if (!(det > 0.05 * (sxx + syy) ** 2)) return null;
  const i11 = syy / det; const i12 = -sxy / det; const i22 = sxx / det;
  return [[ax * i11 + ay * i12, ax * i12 + ay * i22], [bx * i11 + by * i12, bx * i12 + by * i22]];
}
// The corrector move that should cancel error e: from J when known, else a trial move (x first, then y).
function correctorMove(s, c, e, errorOf, sameKind, trial) {
  const tem = TEM_ACTIONS[c.corrector] || {};
  const lim = s.spec.action_limits[c.corrector] || { max: Infinity };
  const J = correctorMap(s, c, errorOf, sameKind);
  let m; let why;
  if (J) {
    const det = J[0][0] * J[1][1] - J[0][1] * J[1][0];
    m = { dx: -(J[1][1] * e.x - J[0][1] * e.y) / det, dy: -(-J[1][0] * e.x + J[0][0] * e.y) / det };
    why = 'worked out from the measured effect of your earlier moves';
  } else {
    const moved = (s.applied || []).filter(a => a.type === c.corrector);
    const firstX = moved.length && Math.abs(moved[0].dx) >= Math.abs(moved[0].dy);
    m = moved.length && firstX ? { dx: 0, dy: trial } : { dx: trial, dy: 0 };
    if (moved.length && !firstX) m = { dx: trial, dy: 0 };
    why = 'a trial move: the direction is learnt from two trial moves, x and y';
  }
  const used = (s.applied || []).filter(a => a.type === c.corrector).reduce((n, a) => n + Math.hypot(a.dx, a.dy), 0);
  const maxLen = 0.98 * Math.min(tem.step || Infinity, tem.session ? tem.session - used : Infinity, lim.max * Math.SQRT2);
  const len = Math.hypot(m.dx, m.dy);
  if (len > maxLen) { m.dx *= maxLen / len; m.dy *= maxLen / len; }
  const each = 0.98 * lim.max; // each number within the per-axis limit
  m.dx = clamp(m.dx, -each, each); m.dy = clamp(m.dy, -each, each);
  if (tem.net) { // and within what is left of the net limit
    const n = netOf(s.applied || [], c.corrector);
    m.dx = clamp(m.dx, 0.98 * (-tem.net - n.x), 0.98 * (tem.net - n.x)); m.dy = clamp(m.dy, 0.98 * (-tem.net - n.y), 0.98 * (tem.net - n.y));
  }
  const digits = lim.max < 0.001 ? 6 : (lim.max < 1 ? 4 : 2);
  return { action: { type: c.corrector, dx: round(m.dx, digits), dy: round(m.dy, digits), ...(c.field ? { field: c.field } : {}) }, why };
}
const intensityStep = (dx, why) => ({ action: { type: 'intensity_change', dx: round(dx, 4), dy: 0 }, why });

// ---- C2 aperture: spread beam centred -----------------------------------------------------------------
function c2State(s) {
  const c = s.spec.done_check;
  const start = lastIndex(s.applied || [], c.corrector) + 1;
  const all = (s.obs || []).filter(o => o.beam);
  const round_ = all.filter(o => o.n >= start); // a frame with n == start comes right after the last corrector move
  const rmin = round_.length ? Math.min(...round_.map(o => o.r)) : null;
  const best = round_.find(o => o.r === rmin) || null;
  // focus is known once the smallest beam of the round has a clearly larger one on both sides of its intensity
  const bracketed = !!best && round_.some(o => o.int < best.int - 1e-9 && o.r >= 1.3 * rmin) && round_.some(o => o.int > best.int + 1e-9 && o.r >= 1.3 * rmin);
  const isFocused = o => bracketed && o.diam <= c.spread / 4 && o.r <= 1.15 * rmin;
  const inBand = o => Math.abs(o.diam - c.spread) <= 5;
  let F = null;
  for (const o of round_) if (isFocused(o) && o.offPct <= c.percent) F = o;
  let S = null;
  if (F) {
    for (const o of round_) {
      if (o.n <= F.n || !inBand(o)) continue;
      if (s.applied.slice(F.n, o.n).some(a => a.type === 'beam_shift')) continue;
      S = o;
    }
  }
  // the spread direction: the sign of the intensity from a centred focus to the first spread beam (else +)
  let dir = 0;
  for (let i = 0; i < all.length && !dir; i++) {
    if (!isFocusedAny(all[i], all, c)) continue;
    const later = all.slice(i + 1).find(o => inBand(o));
    if (later && later.int !== all[i].int) dir = Math.sign(later.int - all[i].int);
  }
  return { start, round: round_, rmin, best, bracketed, isFocused, inBand, F, S, dir: dir || 1 };
}
function isFocusedAny(o, all, c) {
  const near = all.filter(x => Math.abs(x.n - o.n) < 12);
  return o.diam <= c.spread / 4 && o.r <= 1.15 * Math.min(...near.map(x => x.r));
}
function c2Next(s, cur) {
  const c = s.spec.done_check;
  const st = c2State(s);
  if (!cur.beam) return { action: null, why: 'no beam measured: fix the exposure, or stop for the operator' };
  if (st.F && st.S && st.S.offPct <= c.percent) return { action: 'done', why: 'in this round the focused beam was centred and the spread beam is centred' };
  // a spread beam in the band that is off centre: move the aperture here
  if (st.F) s.focusedCentredOnce = true;
  if (st.inBand(cur) && cur.offPct > c.percent && s.focusedCentredOnce) {
    return correctorMove(s, c, cur.off, o => (st.inBand(o) ? o.off : null), (a, b) => Math.abs(a.int - b.int) < 1e-9, 2);
  }
  const prev = [...st.round].reverse().find(o => o !== cur && o.int !== cur.int && o.n < cur.n);
  if (!st.F) {
    // find the focus (smallest beam), then centre it
    if (st.isFocused(cur)) {
      return cur.offPct > c.percent
        ? { action: { type: 'beam_shift', dx: round(-cur.off.x, 1), dy: round(-cur.off.y, 1) }, why: 'centre the focused beam' }
        : intensityStep(st.dir * 0.02, 'the focused beam is centred: spread it (always the same way)');
    }
    const size = cur.diam > c.spread / 2 ? 0.02 : (cur.diam > c.spread / 4 ? 0.01 : 0.005);
    if (st.bracketed) return intensityStep(clamp(st.best.int - cur.int, -0.02, 0.02), 'back to the smallest beam (focus)');
    if (!prev) return intensityStep(-st.dir * size, 'towards focus (the smallest beam)');
    const way = Math.sign(cur.int - prev.int);
    if (cur.r < prev.r) return intensityStep(way * size, 'the beam got smaller: on towards focus, a little past it');
    if (cur === st.best || cur.r < 1.3 * st.rmin) return intensityStep(way * size, 'a little past focus, to be sure it is the smallest');
    return intensityStep(-way * size, 'the beam got larger: back towards focus');
  }
  // focused and centred in this round: spread to the band
  if (cur.diam < c.spread - 5) return intensityStep(st.dir * (cur.diam < c.spread - 15 ? 0.02 : 0.01), `spread the beam to ${c.spread} % of the width`);
  if (cur.diam > c.spread + 5) return intensityStep(-st.dir * 0.005, `a little back: the beam is wider than ${c.spread + 5} %`);
  return { action: null, why: 'spread beam measured' };
}

// ---- condenser stigmation: round through focus --------------------------------------------------------
function stigState(s) {
  const c = s.spec.done_check;
  const start = lastIndex(s.applied || [], c.corrector) + 1;
  const all = (s.obs || []).filter(o => o.beam && o.ratio);
  // focus: the intensity of the smallest beam seen (mean of the axes), once it is passed both ways
  let best = null;
  for (const o of all) if (!best || o.maj + o.min < best.maj + best.min) best = o;
  const passed = best && all.some(o => o.int < best.int - 1e-9 && o.maj + o.min > 1.2 * (best.maj + best.min)) && all.some(o => o.int > best.int + 1e-9 && o.maj + o.min > 1.2 * (best.maj + best.min));
  const focus = passed ? best.int : null;
  const near = (o, at) => focus !== null && Math.abs(o.int - at) <= c.offset * 0.3;
  const round_ = all.filter(o => o.n >= start);
  const at = { under: focus === null ? null : focus - c.offset, focus, over: focus === null ? null : focus + c.offset };
  const seen = {};
  for (const k of ['under', 'focus', 'over']) {
    const o = [...round_].reverse().find(x => near(x, at[k]));
    if (o) seen[k] = o;
  }
  return { start, all, best, focus, at, near, round: round_, seen };
}
// The astigmatism as a vector: half the axis difference along twice the axis angle (under focus; over focus the
// long axis turns 90 degrees, so its sign flips).
function stigError(o, focus) {
  if (!o.ratio || o.ang === null || o.ang === undefined || focus === null) return null;
  const a = 2 * o.ang * Math.PI / 180;
  const k = (o.maj - o.min) / 2 * (o.int < focus ? 1 : -1);
  return { x: k * Math.cos(a), y: k * Math.sin(a) };
}
function stigNext(s, cur) {
  const c = s.spec.done_check;
  const st = stigState(s);
  if (!cur.beam) return { action: null, why: 'no beam measured: fix the exposure, or stop for the operator' };
  if (!cur.ratio) return { action: null, why: 'TemControl sent no major_axis and minor_axis for this frame' };
  if (cur.offPct > 25) return { action: { type: 'beam_shift', dx: round(-cur.off.x, 1), dy: round(-cur.off.y, 1) }, why: 'centre the beam' };
  if (st.focus === null) {
    // go through focus: towards the smaller beam, past it, and back
    const prev = [...st.all].reverse().find(o => o !== cur && o.int !== cur.int);
    const size = st.best && cur.maj + cur.min < 2 * (st.best.maj + st.best.min) ? 0.005 : 0.01;
    if (!prev) return intensityStep(-size, 'go through focus: find the smallest beam');
    const way = Math.sign(cur.int - prev.int);
    const smaller = cur.maj + cur.min < prev.maj + prev.min;
    const pastBest = st.best && cur !== st.best && cur.maj + cur.min > 1.2 * (st.best.maj + st.best.min);
    if (smaller || !pastBest) return intensityStep(way * size, 'go through focus');
    const otherSide = st.all.some(o => Math.sign(o.int - st.best.int) === -way && o.maj + o.min > 1.2 * (st.best.maj + st.best.min));
    return otherSide ? intensityStep(-way * size, 'focus is passed both ways') : intensityStep(-way * 0.01, 'past focus: back through it to the other side');
  }
  const ok = o => o && o.ratio < c.ratio;
  if (ok(st.seen.under) && ok(st.seen.focus) && ok(st.seen.over)) {
    return Math.abs(cur.int) <= 0.02 ? { action: 'done', why: 'round under, at and over focus in this round, intensity near its start' } : intensityStep(-Math.sign(cur.int) * Math.min(0.02, Math.abs(cur.int)), 'round on both sides: bring the intensity back near its start, then done');
  }
  // at under or over focus with an elliptical beam: correct it here
  const side = st.near(cur, st.at.under) ? 'under' : (st.near(cur, st.at.over) ? 'over' : null);
  if (side && !ok(cur)) {
    return correctorMove(s, c, stigError(cur, st.focus), o => stigError(o, st.focus), (a, b) => Math.abs(a.int - b.int) < 1e-9, 0.01);
  }
  const want = !st.seen.under ? 'under' : (!st.seen.focus ? 'focus' : 'over');
  const okHere = side ? ok(cur) : true;
  const to = st.at[want];
  if (!okHere) return { action: null, why: 'elliptical here' };
  return intensityStep(clamp(to - cur.int, -0.02, 0.02), `to ${want === 'focus' ? 'focus' : `just ${want} focus`} (intensity ${round(to, 4)})`);
}

// ---- beam-centre: the whole beam on the picture, centred -----------------------------------------------
const shiftTo = (cur, why) => ({ action: { type: 'beam_shift', dx: round(-cur.off.x, 1), dy: round(-cur.off.y, 1) }, why });
function exposureFix(s, cur, t) {
  const e = exposureKnown(s, t);
  if (cur.max !== null && cur.max >= 4000) return e ? { action: { type: 'exposure', dx: round(Math.max(0.1, e / 2), 2), dy: 0 }, why: 'saturated: half the exposure' } : { action: null, why: 'saturated: shorter exposure' };
  if (cur.max !== null && cur.max < 300) return e ? { action: { type: 'exposure', dx: round(Math.min(400, e * 2), 2), dy: 0 }, why: 'too dark: double the exposure' } : { action: null, why: 'too dark: longer exposure' };
  return null;
}
// One intensity step that makes the beam smaller (way unknown at first: try +0.02, then go the way that shrank it).
function intensityTowards(s, cur, smaller, why) {
  const obs = (s.obs || []).filter(o => o.beam && o.n < cur.n);
  const prev = [...obs].reverse().find(o => o.int !== cur.int);
  let way = 1;
  if (prev) { const grew = cur.r > prev.r; way = Math.sign(cur.int - prev.int) * (grew === smaller ? -1 : 1); }
  return intensityStep(way * 0.02, why);
}
function centreNext(s, cur, t) {
  const c = s.spec.done_check;
  if (!cur.beam) return exposureFix(s, cur, t) || { action: null, why: 'no beam fitted: check the exposure and intensity, else stop for the operator' };
  const fix = exposureFix(s, cur, t);
  if (fix && cur.max >= 4000) return fix;
  if (!cur.whole) {
    if (cur.offPct > 3 && cur.diam < 90) return shiftTo(cur, 'part of the beam is off the picture: bring it in');
    return intensityTowards(s, cur, true, 'the beam overfills the picture: make it smaller with the intensity');
  }
  if (cur.offPct > c.percent) return shiftTo(cur, 'centre the beam');
  return { action: 'done', why: 'the whole beam is on the picture and centred' };
}

// ---- gun-tilt: the brightest tilt, a step either way dimmer -------------------------------------------
function tiltState(s, cur) {
  const c = s.spec.done_check;
  const same = (s.obs || []).filter(o => o.beam && o.max !== null && o.conditions === cur.conditions);
  let best = null;
  for (const o of same) if (o.max < 4000 && (!best || o.max > best.max)) best = o;
  const at = (p, q) => Math.abs(p.x - q.x) < c.step * 0.3 && Math.abs(p.y - q.y) < c.step * 0.3;
  // the way that last made it brighter is tried first
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const prevBest = best && [...same].filter(o => o.n < best.n && o.max < best.max).pop();
  if (prevBest) {
    const w = [Math.sign(Math.round((best.tilt.x - prevBest.tilt.x) / c.step)), Math.sign(Math.round((best.tilt.y - prevBest.tilt.y) / c.step))];
    const k = dirs.findIndex(d => d[0] === w[0] && d[1] === w[1]);
    if (k > 0) dirs.unshift(...dirs.splice(k, 1));
  }
  const probes = best ? dirs.map(([x, y]) => ({ x, y, o: [...same].reverse().find(o => at(o.tilt, { x: best.tilt.x + x * c.step, y: best.tilt.y + y * c.step })) })) : [];
  return { same, best, probes, at };
}
function tiltNext(s, cur, t) {
  const c = s.spec.done_check;
  if (!cur.beam) return exposureFix(s, cur, t) || { action: null, why: 'no beam fitted: stop for the operator' };
  if (cur.max !== null && cur.max >= 4000) return exposureFix(s, cur, t);
  if (Math.abs(cur.diam - c.size) > 15) return intensityTowards(s, cur, cur.diam > c.size, `bring the beam to about ${c.size} % of the width`);
  if (cur.offPct > 5) return shiftTo(cur, 'centre the beam');
  const st = tiltState(s, cur);
  if (!st.best) return { action: null, why: 'no brightness reading (camera_max)' };
  if (!st.at(cur.tilt, st.best.tilt)) {
    return { action: { type: 'gun_tilt_change', dx: round(clamp(st.best.tilt.x - cur.tilt.x, -0.005, 0.005), 5), dy: round(clamp(st.best.tilt.y - cur.tilt.y, -0.005, 0.005), 5) }, why: 'back to the brightest tilt measured' };
  }
  const todo = st.probes.find(p => !p.o);
  if (todo) {
    const n = netOf(s.applied || [], 'gun_tilt_change');
    if (Math.abs(n.x + todo.x * c.step) > 0.05 || Math.abs(n.y + todo.y * c.step) > 0.05) return { action: null, why: 'the gun tilt limit (0.05 from the start) is reached: stop for the operator' };
    return { action: { type: 'gun_tilt_change', dx: todo.x * c.step, dy: todo.y * c.step }, why: 'try one step this way: brighter stays, dimmer comes back' };
  }
  return { action: 'done', why: 'brightest tilt: a step either way in x and y is dimmer' };
}

// ---- gun-shift: the beam stays put between the two spot sizes ------------------------------------------
function shiftState(s) {
  const c = s.spec.done_check;
  const start = lastIndex(s.applied || [], c.corrector) + 1;
  const round_ = (s.obs || []).filter(o => o.beam && o.n >= start);
  let R = null;
  for (const o of round_) if (o.spot === c.ref && o.offPct <= c.percent) R = o;
  let T = null;
  if (R) {
    for (const o of round_) {
      if (o.n <= R.n || o.spot !== c.test) continue;
      if (s.applied.slice(R.n, o.n).some(a => a.type === 'beam_shift')) continue;
      T = o;
    }
  }
  const moved = R && T ? 100 * Math.hypot(T.c.x - R.c.x, T.c.y - R.c.y) / T.w : null;
  return { R, T, moved };
}
function shiftNext(s, cur, t) {
  const c = s.spec.done_check;
  if (!cur.beam) return exposureFix(s, cur, t) || { action: null, why: 'no beam fitted: stop for the operator' };
  const st = shiftState(s);
  const back = s.startSpot !== null && s.startSpot !== undefined ? s.startSpot : c.ref;
  if (st.moved !== null && st.moved <= c.percent) {
    return cur.spot === back ? { action: 'done', why: `stable: centred at spot ${c.ref}, moves ${round(st.moved, 2)} % at spot ${c.test}, spot back at the start` } : { action: { type: 'spot_size_set', dx: back, dy: 0 }, why: 'stable: spot size back to where it started, then done' };
  }
  if (cur.spot !== c.ref && cur.spot !== c.test) return { action: { type: 'spot_size_set', dx: c.ref, dy: 0 }, why: `spot ${c.ref}, the reference` };
  if (cur.spot === c.ref) {
    if (cur.offPct > c.percent) return shiftTo(cur, `centre the beam at spot ${c.ref} with beam shift`);
    return { action: { type: 'spot_size_set', dx: c.test, dy: 0 }, why: `centred at spot ${c.ref}: now spot ${c.test}` };
  }
  // at the test spot: if a centred reference is in this round, correct the move with the gun shift, else back to it
  if (!st.R) return { action: { type: 'spot_size_set', dx: c.ref, dy: 0 }, why: `back to spot ${c.ref} to centre it with beam shift` };
  const err = { x: cur.c.x - st.R.c.x, y: cur.c.y - st.R.c.y };
  const isTest = o => (o.spot === c.test ? o.off : null);
  return correctorMove(s, c, err, isTest, (a, b) => a.spot === c.test && b.spot === c.test, 0.00005);
}

// ---- objective aperture: its shadow centred on the central beam, in diffraction --------------------------
const shadowErr = o => (o.beam && o.shadow && o.inserted && o.mode === 'Diffraction' ? { x: o.shadow.x - o.c.x, y: o.shadow.y - o.c.y } : null);
function apState(s) {
  const c = s.spec.done_check;
  const applied = s.applied || [];
  const lastMove = lastIndex(applied, c.corrector);
  const seen = (s.obs || []).some(o => o.shadow);
  const after = (s.obs || []).filter(o => o.n > lastMove && shadowErr(o));
  const latest = after.length ? after[after.length - 1] : null;
  const pct = latest ? 100 * Math.hypot(shadowErr(latest).x, shadowErr(latest).y) / latest.w : null;
  // centred: measured within the tolerance since the last move (or, without aperture_shadow, not measurable)
  return { seen, pct, centred: pct !== null && pct <= c.percent };
}
function apNext(s, cur, t) {
  const c = s.spec.done_check;
  const st = apState(s);
  const finished = st.centred || !st.seen;
  if (finished && !cur.inserted && cur.mode === 'Imaging' && notDone(s) === null) return { action: 'done', why: 'aperture out and Imaging' };
  if (st.centred) {
    if (cur.inserted) return { action: { type: c.retract, dx: 0, dy: 0 }, why: `centred (${round(st.pct, 2)} % of the width): take the aperture out` };
    return { action: { type: 'projector_mode', dx: 0, dy: 0, field: 'Imaging' }, why: 'centred and out: back to Imaging' };
  }
  const e = exposureKnown(s, t);
  if (cur.mode !== 'Diffraction' && (e === null || e > SAFE_DIFFRACTION_EXPOSURE_MS)) return { action: { type: 'exposure', dx: 1, dy: 0 }, why: `exposure at most ${SAFE_DIFFRACTION_EXPOSURE_MS} ms before diffraction` };
  if (!cur.inserted) return { action: { type: c.insert, dx: 0, dy: 0 }, why: 'put the aperture in' };
  if (cur.mode !== 'Diffraction') return { action: { type: 'projector_mode', dx: 0, dy: 0, field: 'Diffraction' }, why: 'diffraction, to see the aperture shadow' };
  if (!cur.shadow) return { action: null, why: 'TemControl measures no aperture shadow: judge it from the frame (the round lit area; the central beam is the bright spot). Move the aperture until the spot is at the shadow centre; magnification_step if the shadow does not fit.' };
  return correctorMove(s, c, shadowErr(cur), shadowErr, () => true, 2);
}

// ---- facts for the model, every turn ----------------------------------------------------------------
function facts(s, cur) {
  const c = s.spec.done_check;
  const beam = cur.beam
    ? { diameter_pct_of_width: round(cur.diam, 1), centre_off_pct_of_width: round(cur.offPct, 2), centre_off_px: { dx: round(cur.off.x), dy: round(cur.off.y) }, ...(cur.ratio ? { long_short_axis_ratio: round(cur.ratio, 3), axis_angle_deg: cur.ang === null ? null : round(cur.ang) } : {}) }
    : 'no beam measured on this frame';
  const out = { intensity_sum_now: round(cur.int, 4), beam };
  if (cur.max !== null) out.camera_max = cur.max;
  if (cur.beam) out.beam.whole_beam_on_picture = cur.whole;
  if (c.kind === 'aperture_centred') {
    const st = apState(s);
    out.projector_mode_now = cur.mode || 'not changed in this session';
    out.aperture = cur.inserted ? 'inserted' : 'retracted (or not inserted in this session)';
    out.beam_is = 'the central beam (bright spot), not the aperture shadow';
    const e = shadowErr(cur);
    if (e) out.shadow_centre_minus_central_beam_px = { x: round(e.x, 1), y: round(e.y, 1), pct_of_width: round(100 * Math.hypot(e.x, e.y) / cur.w, 2) };
    out.centred_since_last_aperture_move = st.seen ? st.centred : 'no aperture_shadow measured: judge from the frame';
    out.next = apNext(s, cur, s._t);
    out.done_needs = `${st.seen ? `the aperture shadow centred on the central beam within ${c.percent} % of the width (measured, since the last move), then ` : ''}${c.retract} and projector_mode Imaging last`;
  } else if (c.kind === 'centred_whole') {
    out.next = centreNext(s, cur, s._t);
    out.done_needs = `the whole beam on the picture (its edge inside) and its centre within ${c.percent} % of the width of the target`;
  } else if (c.kind === 'gun_tilt_best') {
    const st = tiltState(s, cur);
    out.gun_tilt_from_start = { dx: round(cur.tilt.x, 5), dy: round(cur.tilt.y, 5) };
    out.brightest_so_far = st.best ? { camera_max: st.best.max, gun_tilt_from_start: { dx: round(st.best.tilt.x, 5), dy: round(st.best.tilt.y, 5) } } : null;
    out.steps_either_way = st.probes.map(p => ({ dx: p.x * c.step, dy: p.y * c.step, camera_max: p.o ? p.o.max : 'not measured' }));
    out.next = tiltNext(s, cur, s._t);
    out.done_needs = `at the brightest gun tilt (camera_max below 4000), a step of ${c.step} either way in x and y measured dimmer, with nothing else changed; the beam about ${c.size} % of the width and centred`;
  } else if (c.kind === 'gun_shift_stable') {
    const st = shiftState(s);
    out.spot_size_now = cur.spot;
    out.spot_size_at_start = s.startSpot;
    out.gun_shift_from_start = netOf(s.applied || [], 'gun_shift_change');
    out.this_round = { centred_at_reference_spot: !!st.R, moved_at_test_spot_pct_of_width: st.moved === null ? 'not measured yet' : round(st.moved, 2) };
    out.next = shiftNext(s, cur, s._t);
    out.done_needs = `since your last gun_shift_change: centred within ${c.percent} % at spot ${c.ref}, then at spot ${c.test} within ${c.percent} % of that place (no beam_shift in between), and the spot size back where it started`;
  } else if (c.kind === 'last') {
    out.focus_sum_now_m = cur.focus;
    out.projector_mode_now = cur.mode || 'not changed in this session';
    out.history = (s.obs || []).slice(-10).map(o => ({ turn: o.turn, intensity_sum: round(o.int, 4), focus_sum_m: o.focus, mode: o.mode || '-', spot_radius_px: o.beam ? round(o.r, 1) : null }));
    out.objective_aperture = (() => { const i = Math.max(lastIndex(s.applied || [], 'objective_aperture_insert'), lastIndex(s.applied || [], 'objective_aperture_retract')); return i < 0 ? 'not changed in this session' : (s.applied[i].type.endsWith('insert') ? 'inserted' : 'retracted'); })();
    out.done_needs = c.conds.map(x => (x.field ? `the last ${x.action} ${x.field}` : `${x.action} as the last of ${x.of.join(' and ')}`)).join(', ');
  } else if (c.kind === 'spread_centred') {
    const st = c2State(s);
    out.this_round = { focused_beam_centred: !!st.F, spread_beam: st.S ? { centre_off_pct_of_width: round(st.S.offPct, 2), within: st.S.offPct <= c.percent } : 'not measured yet', smallest_diameter_pct: st.rmin === null ? null : round(200 * st.rmin / cur.w, 1) };
    out.next = c2Next(s, cur);
    out.done_needs = `in one round (since your last ${c.corrector}): the focused beam centred within ${c.percent} % of the width, then (no beam_shift since) the beam spread to ${c.spread} % (+-5) of the width with its centre within ${c.percent} %`;
  } else {
    const st = stigState(s);
    out.focus_intensity = st.focus === null ? 'not found yet: go through focus' : round(st.focus, 4);
    out.this_round = Object.fromEntries(['under', 'focus', 'over'].map(k => [k, st.seen[k] ? { ratio: round(st.seen[k].ratio, 3), round: st.seen[k].ratio < c.ratio } : 'not measured yet']));
    out.next = stigNext(s, cur);
    out.done_needs = `in one round (since your last ${c.corrector}): long/short axis below ${c.ratio} just under focus, at focus and just over focus (focus -+ ${c.offset}), then the intensity within 0.02 of its start`;
  }
  return out;
}

// ---- refusals ----------------------------------------------------------------------------------------
// Why "done" is refused now, or null.
function notDone(s) {
  const c = s.spec.done_check;
  if (c.kind === 'last') {
    for (const x of c.conds) {
      if (x.field) {
        const i = lastIndex(s.applied || [], x.action);
        if (i < 0 || s.applied[i].field !== x.field) return `not done yet: the last ${x.action} must be ${x.field} (it is ${i < 0 ? 'not set in this session' : s.applied[i].field}).`;
      } else {
        const i = Math.max(...x.of.map(a => lastIndex(s.applied || [], a)));
        if (i < 0 || s.applied[i].type !== x.action) return `not done yet: ${x.action} must be the last of ${x.of.join(' and ')}.`;
      }
    }
    return null;
  }
  const obs = (s.obs || []);
  const cur = obs[obs.length - 1];
  if (!cur) return 'not done yet: nothing measured.';
  if (c.kind === 'aperture_centred') {
    const st = apState(s);
    const applied = s.applied || [];
    if (st.seen && !st.centred) return `not done yet: the aperture shadow must be measured centred on the central beam within ${c.percent} % of the width since the last aperture move (${st.pct === null ? 'not measured' : `${round(st.pct, 2)} %`}).`;
    const i = Math.max(lastIndex(applied, c.insert), lastIndex(applied, c.retract));
    if (i < 0 || applied[i].type !== c.retract) return `not done yet: ${c.retract} first.`;
    const j = lastIndex(applied, 'projector_mode');
    if (j >= 0 && applied[j].field !== 'Imaging') return 'not done yet: projector_mode Imaging first.';
    return null;
  }
  if (c.kind === 'centred_whole') {
    if (!cur.beam) return 'not done yet: no beam fitted on this frame.';
    if (!cur.whole) return 'not done yet: part of the beam is off the picture (its edge must be inside).';
    if (cur.offPct > c.percent) return `not done yet: the beam is ${round(cur.offPct, 2)} % of the width off the target (at most ${c.percent} %).`;
    return null;
  }
  if (c.kind === 'gun_tilt_best') {
    const st = tiltState(s, cur);
    if (!st.best) return 'not done yet: no brightness reading (camera_max) below 4000.';
    if (!st.at(cur.tilt, st.best.tilt)) return 'not done yet: the gun tilt is not at the brightest one measured; go back to it.';
    if (Math.abs(cur.diam - c.size) > 15 || cur.offPct > 5) return `not done yet: the beam must be about ${c.size} % of the width and centred.`;
    const missing = st.probes.filter(p => !p.o).map(p => `${p.x * c.step},${p.y * c.step}`);
    if (missing.length) return `not done yet: a tilt step of ${missing.join(' and ')} from the brightest is not measured (with nothing else changed).`;
    const brighter = st.probes.find(p => p.o.max >= st.best.max && p.o !== st.best);
    if (brighter) return 'not done yet: a step from the brightest is as bright; go on.';
    return null;
  }
  if (c.kind === 'gun_shift_stable') {
    const st = shiftState(s);
    if (!st.R) return `not done yet: no beam centred within ${c.percent} % at spot ${c.ref} since your last gun_shift_change.`;
    if (st.moved === null) return `not done yet: spot ${c.test} not measured after the centred spot ${c.ref} (without beam_shift in between).`;
    if (st.moved > c.percent) return `not done yet: at spot ${c.test} the beam moves ${round(st.moved, 2)} % of the width (at most ${c.percent} %).`;
    if (s.startSpot !== null && s.startSpot !== undefined ? cur.spot !== s.startSpot : cur.spot === c.test) return `not done yet: set the spot size back to ${s.startSpot !== null && s.startSpot !== undefined ? s.startSpot : 'the start (not 3)'} first.`;
    return null;
  }
  if (c.kind === 'spread_centred') {
    const st = c2State(s);
    if (!st.F) return `not done yet: no focused beam centred within ${c.percent} % of the width since your last ${c.corrector}.`;
    if (!st.S) return `not done yet: since the centred focused beam, no beam spread to ${c.spread} % (+-5) of the width measured without a beam_shift in between.`;
    if (st.S.offPct > c.percent) return `not done yet: the spread beam is ${round(st.S.offPct, 2)} % of the width off centre (at most ${c.percent} %).`;
    return null;
  }
  const st = stigState(s);
  if (st.focus === null) return 'not done yet: focus not found (go through it both ways).';
  for (const k of ['under', 'focus', 'over']) {
    const o = st.seen[k];
    if (!o) return `not done yet: ${k === 'focus' ? 'at focus' : `just ${k} focus`} not measured since your last ${c.corrector}.`;
    if (o.ratio >= c.ratio) return `not done yet: ${k === 'focus' ? 'at focus' : `just ${k} focus`} the long/short axis ratio is ${round(o.ratio, 3)} (below ${c.ratio} needed).`;
  }
  if (Math.abs(cur.int) > 0.02) return `not done yet: the intensity is ${round(cur.int, 4)} from its start; bring it back within 0.02 first.`;
  return null;
}

// Why this step is refused, or null: the projector's exposure rail (every skill), and the skills' own rules.
function stepRefused(s, type, dx, field, t, dy = 0) {
  const applied = s.applied || [];
  if (type === 'projector_mode' && field === 'Diffraction') {
    const e = exposureKnown(s, t);
    if (e === null || e > SAFE_DIFFRACTION_EXPOSURE_MS) return `projector_mode Diffraction only with the exposure at ${SAFE_DIFFRACTION_EXPOSURE_MS} ms or less (it is ${e === null ? 'not known: set it with exposure first' : `${e} ms`}): the central beam is very bright.`;
  }
  if (type === 'exposure' && projectorMode(applied) === 'Diffraction' && dx > SAFE_DIFFRACTION_EXPOSURE_MS) {
    return `exposure ${dx} ms in diffraction: at most ${SAFE_DIFFRACTION_EXPOSURE_MS} ms while the projector is in Diffraction.`;
  }
  const tem = TEM_ACTIONS[type];
  if (tem && tem.net) {
    const n = netOf(applied, type);
    if (Math.abs(n.x + dx) > tem.net + 1e-12 || Math.abs(n.y + dy) > tem.net + 1e-12) return `${type} would take it more than ${tem.net} from the start (now ${round(n.x, 6)}, ${round(n.y, 6)}); gun_restore goes back to the start.`;
  }
  const c = s.spec.done_check;
  if (c && c.kind === 'gun_shift_stable' && type === 'beam_shift' && spotNow(s, t) === c.test) return `beam_shift is not used at spot size ${c.test}: centre with gun_shift_change here, or go back to spot ${c.ref}.`;
  if (c && c.kind === 'round_through_focus' && type === c.corrector && c.field && field !== c.field) return `${type} only with field ${c.field} in this skill.`;
  return null;
}

module.exports = { parse, handles, observe, notDone, stepRefused, KINDS, SAFE_DIFFRACTION_EXPOSURE_MS, _c2State: c2State, _stigState: stigState };
