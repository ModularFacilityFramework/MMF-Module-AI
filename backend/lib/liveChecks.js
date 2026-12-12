// Measured checks for TemControl live skills (values: model): what the module itself measures from TemControl's
// per-frame readings, the plan it gives the model each turn ("measured": the numbers and the next action), and the
// hard refusals (done before the goal is measured, unsafe steps). lib/live.js calls these.
//
// done_check forms handled here (the skill's frontmatter):
//   done_check: spread_centred 40 2 c2_aperture_move
//     C2 aperture centring (the TUI's "Aperture centering"): in one round (since the last move of the corrector),
//     the focused beam (at most a quarter of the spread size across and within 15 % of the smallest seen in the
//     round) centred within 2 % of the frame width, then, with no beam_shift since, the beam spread to 40 % (+-5) of
//     the frame width with its centre within 2 % of the width of the frame centre.
//     Needs per frame: centroid {x, y} and radius (px).
//   done_check: round_through_focus 1.1 stigmator_change Condenser 0.01
//     Condenser stigmation: in one round (since the last stigmator move), the beam's long/short axis below 1.1 just
//     under focus, at focus and just over focus (focus +- 0.01 intensity), and the intensity back within 0.02 of its
//     start. Needs per frame: centroid, radius, major_axis, minor_axis (px) and axis_angle (degrees).
//   done_check: last projector_mode Imaging
//     done only when the last projector_mode applied was Imaging.
// Safety rail for every skill (temActions.js "safe"): projector_mode Diffraction only with the exposure known to be
// at most SAFE_DIFFRACTION_EXPOSURE_MS, and no exposure above it while in Diffraction.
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
  let m = /^spread_centred\s+([0-9.]+)\s+([0-9.]+)\s+([a-z][a-z0-9_]*)$/.exec(s);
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
  m = /^last\s+([a-z][a-z0-9_]*)\s+([A-Za-z]+)$/.exec(s);
  if (m) {
    if (!actions.includes(m[1]) || !(actionFields[m[1]] || []).includes(m[2])) throw new Error('done_check: last <action> <field value>, e.g. "last projector_mode Imaging".');
    return { kind: 'last', action: m[1], field: m[2] };
  }
  return null;
}
const KINDS = ['spread_centred', 'round_through_focus', 'last'];
const handles = c => !!c && KINDS.includes(c.kind);

// ---- what has been applied ------------------------------------------------------------------------------
const sumOf = (applied, type, upTo = applied.length) => applied.slice(0, upTo).filter(a => a.type === type).reduce((n, a) => n + a.dx, 0);
const lastIndex = (applied, type) => { for (let i = applied.length - 1; i >= 0; i--) if (applied[i].type === type) return i; return -1; };
function projectorMode(applied) {
  const i = lastIndex(applied, 'projector_mode');
  return i < 0 ? null : applied[i].field;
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
  const centre = point(m.centroid);
  const radius = num(m.radius);
  const tgt = point(m.screen_centre);
  const frac = tgt && tgt.x >= 0 && tgt.x <= 1 && tgt.y >= 0 && tgt.y <= 1;
  const target = tgt ? { x: frac ? tgt.x * f.width : tgt.x, y: frac ? tgt.y * f.height : tgt.y } : { x: f.width / 2, y: f.height / 2 };
  const applied = s.applied || [];
  const o = { turn: t.turn, n: applied.length, int: sumOf(applied, 'intensity_change'), focus: sumOf(applied, 'focus_change'), mode: projectorMode(applied), w: f.width, beam: !!(centre && radius > 0) };
  if (o.beam) {
    o.r = radius;
    o.diam = 200 * radius / f.width;                       // % of the frame width
    o.off = { x: centre.x - target.x, y: centre.y - target.y };
    o.offPct = 100 * Math.hypot(o.off.x, o.off.y) / f.width;
    const maj = num(m.major_axis); const mnr = num(m.minor_axis); const ang = num(m.axis_angle);
    if (maj > 0 && mnr > 0) { o.maj = Math.max(maj, mnr); o.min = Math.min(maj, mnr); o.ratio = o.maj / o.min; o.ang = ang; }
  }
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
  const digits = Math.abs(lim.max) < 1 ? 4 : 2;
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

// ---- facts for the model, every turn ----------------------------------------------------------------
function facts(s, cur) {
  const c = s.spec.done_check;
  const beam = cur.beam
    ? { diameter_pct_of_width: round(cur.diam, 1), centre_off_pct_of_width: round(cur.offPct, 2), centre_off_px: { dx: round(cur.off.x), dy: round(cur.off.y) }, ...(cur.ratio ? { long_short_axis_ratio: round(cur.ratio, 3), axis_angle_deg: cur.ang === null ? null : round(cur.ang) } : {}) }
    : 'no beam measured on this frame';
  const out = { intensity_sum_now: round(cur.int, 4), beam };
  if (c.kind === 'last') {
    out.focus_sum_now_m = cur.focus;
    out.projector_mode_now = cur.mode || 'not changed in this session';
    out.history = (s.obs || []).slice(-10).map(o => ({ turn: o.turn, intensity_sum: round(o.int, 4), focus_sum_m: o.focus, mode: o.mode || '-', spot_radius_px: o.beam ? round(o.r, 1) : null }));
    out.done_needs = `the last ${c.action} ${c.field}`;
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
    const i = lastIndex(s.applied || [], c.action);
    if (i < 0 || s.applied[i].field !== c.field) return `not done yet: the last ${c.action} must be ${c.field} (it is ${i < 0 ? 'not set in this session' : s.applied[i].field}).`;
    return null;
  }
  const obs = (s.obs || []);
  const cur = obs[obs.length - 1];
  if (!cur) return 'not done yet: nothing measured.';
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
function stepRefused(s, type, dx, field, t) {
  const applied = s.applied || [];
  if (type === 'projector_mode' && field === 'Diffraction') {
    const e = exposureKnown(s, t);
    if (e === null || e > SAFE_DIFFRACTION_EXPOSURE_MS) return `projector_mode Diffraction only with the exposure at ${SAFE_DIFFRACTION_EXPOSURE_MS} ms or less (it is ${e === null ? 'not known: set it with exposure first' : `${e} ms`}): the central beam is very bright.`;
  }
  if (type === 'exposure' && projectorMode(applied) === 'Diffraction' && dx > SAFE_DIFFRACTION_EXPOSURE_MS) {
    return `exposure ${dx} ms in diffraction: at most ${SAFE_DIFFRACTION_EXPOSURE_MS} ms while the projector is in Diffraction.`;
  }
  const c = s.spec.done_check;
  if (c && c.kind === 'round_through_focus' && type === c.corrector && c.field && field !== c.field) return `${type} only with field ${c.field} in this skill.`;
  return null;
}

module.exports = { parse, handles, observe, notDone, stepRefused, KINDS, SAFE_DIFFRACTION_EXPOSURE_MS, _c2State: c2State, _stigState: stigState };
