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
//   centred_whole 2 0.3 0.05         beam-centre (MiCo's FindBeam, FocusBeam to 0.3 of the field, CenterBeam): the
//                                    plan focuses first; done needs the beam fitted with its whole edge inside the picture and its
//                                    centre within 2 % of the width of the target.
//   spread_centred 40 2 c2_aperture_move 0.4
//                                    (the optional last number: once the aperture's effect is measured, the aperture
//                                    move worked out from the spread beam's offset must be at most 0.4 um)
//                                    c2-centring (TUI "Aperture centering"): in one round (since the last corrector
//                                    move) the focused beam (passed both ways, smallest) centred within 2 %, then, with
//                                    no beam_shift since, the beam spread to 40 % (+-5) of the width within 2 %.
//   round_through_focus 1.1 stigmator_change Condenser 0.01
//                                    condenser-stigmation: since the last stigmator move, long/short axis below 1.1
//                                    just under, at and just over focus (focus -+ 0.01), then intensity within 0.02.
//   gun_tilt_best 50 0.001           gun-tilt: the beam about 50 % (+-15) of the width and centred within 5 %, and at
//                                    the brightest gun tilt measured (camera_max below 4000), a step of 0.001 either
//                                    way in x and in y measured dimmer, with nothing else changed in between.
//   gun_tilt_edges 0.005 0.5 20 0.05196 0.000625
//                                    gun-tilt (MiCo's AlignGunTilt): a pass scans x, then y (x at its middle): coarse
//                                    steps of 0.005 on screen_current_na until it falls below 0.5 of the highest current
//                                    on each side (the extractor aperture's edges), then bisection until each edge lies
//                                    between two points 0.000625 apart; the edge is where the current crosses 0.5; the
//                                    tilt is set to the middle. Misalignment = (middle - tilt at the scan's start) x
//                                    0.05196 m a unit. done only after a pass with both misalignments below 20 um, the
//                                    tilt within 20 um of both middles; otherwise another pass from there (it starts
//                                    near the edges found).
//   gun_shift_stable 2 9 3           gun-shift: since the last gun_shift_change, the beam centred within 2 % at spot 9
//                                    and then within 2 % of that place at spot 3, no beam_shift in between, and the
//                                    spot size back where it started (when known; else not 3).
//   aperture_centred 1 objective_aperture_move
//                                    objective-aperture: in Diffraction with the aperture in, the shadow's centre
//                                    (aperture_shadow {x, y, radius, fit_rms, central_beam {x, y, radius}}) within 1 %
//                                    of the width of its central_beam (else of centroid), measured since the last
//                                    aperture move; then retracted and projector_mode Imaging last. TemControl leaves
//                                    aperture_shadow out when the shadow is not sharp and round: then a focus search.
//   fine_alignment 1e-8 0.9 5e-8      fine-alignment-carbon (MiCo's Optimize Optics, image part): done only when the
//                                    whole sequence ran: since the last alignments_restore a coma_measure with both
//                                    differences below 5e-8 and no coma-free move after it, the aperture inserted, and
//                                    the latest falcon_measure (nothing changed since) with thon ok, astigmatism_m below
//                                    1e-8 and astigmatism_fit_error below 0.9 (TemControl's own rule). The plan given each
//                                    turn: aperture out, defocus about 1 um, objective stigmator to 1e-8, coma-free until
//                                    both coma defocus differences are below 5e-8, stigmator to half of 1e-8, aperture in,
//                                    stigmator to 1e-8. Needs measurements.thon after falcon_measure and
//                                    measurements.coma after coma_measure.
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
  let m = /^centred_whole\s+([0-9.]+)(?:\s+([0-9.]+)\s+([0-9.]+))?$/.exec(s);
  if (m) {
    if (!(Number(m[1]) > 0 && Number(m[1]) <= 20) || !actions.includes('beam_shift') || (m[2] && (!(Number(m[2]) > 0.05 && Number(m[2]) < 0.9) || !(Number(m[3]) > 0 && Number(m[3]) < 0.3) || !actions.includes('intensity_change')))) {
      throw new Error('done_check: centred_whole <tolerance % of the width> [<diameter target, fraction of the field> <its tolerance>], with beam_shift (and intensity_change) among the actions.');
    }
    return { kind: 'centred_whole', percent: Number(m[1]), ...(m[2] ? { size: Number(m[2]), sizeTol: Number(m[3]) } : {}) };
  }
  m = /^gun_tilt_best\s+([0-9.]+)\s+([0-9.]+)$/.exec(s);
  if (m) {
    if (!(Number(m[1]) >= 10 && Number(m[1]) <= 90) || !(Number(m[2]) > 0 && Number(m[2]) <= 0.005) || !actions.includes('gun_tilt_change')) throw new Error('done_check: gun_tilt_best <beam size % of the width> <tilt step, at most 0.005>, with gun_tilt_change among the actions.');
    return { kind: 'gun_tilt_best', size: Number(m[1]), step: Number(m[2]) };
  }
  m = /^gun_tilt_edges\s+([0-9.]+)\s+([0-9.]+)(?:\s+([0-9.]+)\s+([0-9.eE+-]+)\s+([0-9.eE+-]+))?$/.exec(s);
  if (m) {
    const [step, level, um, mPer, res] = [m[1], m[2], m[3] || 20, m[4] || 0.05196, m[5] || 0.000625].map(Number);
    if (!(step > 0 && step <= 0.005) || !(level > 0.1 && level < 0.9) || !(um > 0 && um <= 1000) || !(mPer > 0 && mPer < 10) || !(res > 0 && res <= step) || !actions.includes('gun_tilt_change')) throw new Error('done_check: gun_tilt_edges <coarse step, at most 0.005> <edge level, fraction of the highest current> [<done: misalignment below this many um> <m of misalignment per unit of gun tilt> <edge found to this many units, at most the step>], with gun_tilt_change among the actions.');
    return { kind: 'gun_tilt_edges', step, level, um, mPer, res };
  }
  m = /^gun_shift_stable\s+([0-9.]+)\s+([0-9]+)\s+([0-9]+)$/.exec(s);
  if (m) {
    if (!(Number(m[1]) > 0 && Number(m[1]) <= 20) || !['gun_shift_change', 'spot_size_set', 'beam_shift'].every(a => actions.includes(a))) throw new Error('done_check: gun_shift_stable <tolerance %> <reference spot> <test spot>, with gun_shift_change, spot_size_set and beam_shift among the actions.');
    return { kind: 'gun_shift_stable', percent: Number(m[1]), ref: Number(m[2]), test: Number(m[3]), corrector: 'gun_shift_change' };
  }
  m = /^fine_alignment\s+([0-9.eE+-]+)\s+([0-9.]+)\s+([0-9.eE+-]+)$/.exec(s);
  if (m) {
    const need = ['falcon_measure', 'coma_measure', 'stigmator_change', 'coma_free_change', 'focus_change', 'objective_aperture_insert', 'objective_aperture_retract'];
    if (!(Number(m[1]) > 0 && Number(m[1]) < 1e-6) || !(Number(m[2]) > 0 && Number(m[2]) <= 1) || !(Number(m[3]) > 0 && Number(m[3]) < 1e-5) || !need.every(a => actions.includes(a)) || (actionFields.stigmator_change || []).join() !== 'Objective') {
      throw new Error(`done_check: fine_alignment <astigmatism m> <fit error> <coma defocus difference m>, with ${need.join(', ')} among the actions and action_fields: stigmator_change=Objective.`);
    }
    return { kind: 'fine_alignment', astig: Number(m[1]), fit: Number(m[2]), coma: Number(m[3]), insert: 'objective_aperture_insert', retract: 'objective_aperture_retract' };
  }
  m = /^aperture_centred\s+([0-9.]+)\s+([a-z][a-z0-9_]*)$/.exec(s);
  if (m) {
    const stem = m[2].replace(/_move$/, '');
    if (!(Number(m[1]) > 0 && Number(m[1]) <= 10) || !/_move$/.test(m[2]) || ![m[2], `${stem}_insert`, `${stem}_retract`, 'projector_mode'].every(a => actions.includes(a))) throw new Error('done_check: aperture_centred <tolerance %> <x_move>, with <x>_insert, <x>_retract and projector_mode among the actions.');
    return { kind: 'aperture_centred', percent: Number(m[1]), corrector: m[2], insert: `${stem}_insert`, retract: `${stem}_retract` };
  }
  m = /^spread_centred\s+([0-9.]+)\s+([0-9.]+)\s+([a-z][a-z0-9_]*)(?:\s+([0-9.]+))?$/.exec(s);
  if (m) {
    if (!(Number(m[1]) > 5 && Number(m[1]) < 95) || !(Number(m[2]) > 0 && Number(m[2]) <= 20) || !actions.includes(m[3]) || !xyActions.includes(m[3]) || !actions.includes('intensity_change') || !actions.includes('beam_shift')) {
      throw new Error('done_check: spread_centred <spread % of the frame width> <tolerance %> <xy corrector action>, with intensity_change and beam_shift among the actions.');
    }
    return { kind: 'spread_centred', spread: Number(m[1]), percent: Number(m[2]), corrector: m[3], ...(m[4] ? { um: Number(m[4]) } : {}) };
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
// MiCo's screen current (on this Tundra at 13000x Microprobe, spot 4): visible above 0.2 nA; below 0.015 nA no beam
const CURRENT_VISIBLE_NA = 0.2;
const CURRENT_NONE_NA = 0.015;
const KINDS = ['gun_tilt_edges', 'fine_alignment', 'aperture_centred', 'centred_whole', 'spread_centred', 'round_through_focus', 'gun_tilt_best', 'gun_shift_stable', 'last'];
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
// dx and dy of `type` added up since the start or the last restore of it (gun_restore, alignments_restore)
function netOf(applied, type) {
  const from = lastIndex(applied, (TEM_ACTIONS[type] && TEM_ACTIONS[type].restore) || 'gun_restore') + 1;
  return applied.slice(from).filter(a => a.type === type).reduce((n, a) => ({ x: n.x + a.dx, y: n.y + a.dy }), { x: 0, y: 0 });
}
// The exposure: TemControl's measurements.exposure_ms (it exposes automatically before every picture), and the
// last exposure action where a skill still has one; the larger of the two when both are known.
function exposureKnown(s, t) {
  const known = [];
  const i = lastIndex(s.applied || [], 'exposure');
  if (i >= 0) known.push(s.applied[i].dx);
  for (const src of [t && t.measurements, t && t.state]) {
    const v = src && num(src.exposure_ms);
    if (v !== null) { known.push(v); break; }
  }
  return known.length ? Math.max(...known) : null;
}

// ---- observations ------------------------------------------------------------------------------------
// ---- TemControl's BEAM MAP ------------------------------------------------------------------------------
// Measured by TemControl at the step's settings and sent in the turn text (or as the first lesson), e.g.
//   BEAM MAP measured here by TemControl: crossover 0.4797; slope below crossover -0.0396 FoV per +0.001; slope above
//   +0.042 FoV per +0.001; intensity for 0.3 FoV 0.4864; beam shift +100 nm in x moves the beam (-8.5, -4.1) px,
//   +100 nm in y moves it (-3.4, +8.9) px
// or as measurements.beam_map {crossover, slope_below, slope_above (FoV a unit of intensity), intensity_for_target,
// shift_x_px_per_nm {x, y}, shift_y_px_per_nm {x, y}}. Returns {xo, kb, ka (per unit of intensity), it, M (px a metre:
// xx, yx = the move for +x; xy, yy = for +y)} or null.
const NUM = '([-+]?\\d*\\.?\\d+(?:e[-+]?\\d+)?)';
function beamMapOf(t) {
  const m = t.measurements || {};
  const b = m.beam_map && typeof m.beam_map === 'object' ? m.beam_map : null;
  if (b) {
    const n = k => num(b[k]);
    const sx = point(b.shift_x_px_per_nm); const sy = point(b.shift_y_px_per_nm);
    const mp = { spot: n('spot'), xo: n('crossover'), kb: n('slope_below') === null ? null : -Math.abs(n('slope_below')), ka: n('slope_above') === null ? null : Math.abs(n('slope_above')), it: n('intensity_for_target'), M: sx && sy ? { xx: sx.x * 1e9, yx: sx.y * 1e9, xy: sy.x * 1e9, yy: sy.y * 1e9 } : null };
    return mp.ka && mp.kb ? mp : null;
  }
  const texts = [t.text, ...(Array.isArray(t.lessons) ? t.lessons : (t.lessons && typeof t.lessons === 'object' ? Object.values(t.lessons) : []))].filter(x => typeof x === 'string');
  const src = texts.find(x => /beam\s*map/i.test(x));
  if (!src) return null;
  const txt = src.slice(src.search(/beam\s*map/i)).replace(/[−–]/g, '-').replace(/µ/g, 'u').toLowerCase();
  const get = re => { const r = re.exec(txt); return r ? Number(r[1]) : null; };
  const slope = side => {
    const r = new RegExp(`${side}[^;\\n]*?${NUM}\\s*(?:fov)?\\s*(?:per|/|a)\\s*\\+?${NUM}?\\s*(?:of\\s*)?(?:intensity|unit)?`).exec(txt.replace(/crossover\s*\(?(?:at\s*|[:=]\s*)?\d*\.\d+\)?/g, 'crossover'));
    if (!r) return null;
    const v = Math.abs(Number(r[1])); const per = r[2] ? Number(r[2]) : (v < 1 ? 0.001 : 1);
    return per > 0 ? v / per : null;
  };
  const shift = ax => {
    const r = new RegExp(`\\+?${NUM}\\s*(nm|um|m)\\s*(?:in\\s*)?${ax}\\b[^(\\n]*\\(\\s*${NUM}\\s*,\\s*${NUM}\\s*\\)`).exec(txt);
    if (!r) return null;
    const metres = Number(r[1]) * { nm: 1e-9, um: 1e-6, m: 1 }[r[2]];
    return metres > 0 ? { x: Number(r[3]) / metres, y: Number(r[4]) / metres } : null;
  };
  const xo = get(new RegExp(`crossover\\s*(?:is\\s*)?(?:at\\s*)?(?:intensity\\s*)?[:=]?\\s*${NUM}`));
  const kb = slope('below'); const ka = slope('above');
  const it = get(new RegExp(`(?:intensity[_ ]for[_ ](?:the[_ ])?(?:target|0\\.30?(?:\\s*fov)?)|0\\.30?\\s*fov\\s*(?:is\\s*)?at(?:\\s*intensity)?)\\s*[:=]?\\s*${NUM}`));
  const sx = shift('x'); const sy = shift('y');
  if (!ka || !kb) return null;
  const sp = /spot\s*(?:size\s*)?(\d+)/.exec(txt);
  return { spot: sp ? Number(sp[1]) : null, xo, kb: -kb, ka, it, M: sx && sy ? { xx: sx.x, yx: sx.y, xy: sy.x, yy: sy.y } : null };
}
// TemControl's rule 2: compare what the last worked-out move did with what was expected; more than 30 % off: say so and
// recompute (an intensity move the wrong way means the beam is on the other side of crossover; a slope 30 % off is
// replaced by the measured one).
function checkExpect(s, o, applied) {
  const e = s._expect; s._check = null;
  const la = applied[applied.length - 1];
  if (!e || !la || la.type !== e.action.type || Math.abs(la.dx - e.action.dx) > 1e-12 || !e.from.beam || !o.beam) return;
  if (e.dd !== undefined) {
    const meas = o.d - e.from.d;
    if (Math.abs(e.dd) < 0.02) return;
    const off = Math.abs(meas - e.dd) / Math.abs(e.dd);
    let note = 'as expected';
    if (meas * e.dd < 0 && Math.abs(meas) > 0.02) { s._side = e.side === 'above' ? 'below' : 'above'; note = `the other way: the beam is ${s._side} crossover; recomputed`; } else if (off > 0.3 && e.side === 'above' && Math.abs(la.dx) > 0) {
      s._kEff = { ...(s._kEff || {}), above: meas / la.dx }; note = `more than 30 % off: recomputed with the measured slope ${round(meas / la.dx, 2)} a unit`;
    }
    s._check = { action: `intensity_change ${la.dx}`, expected_diameter_change: round(e.dd, 3), measured: round(meas, 3), off_pct: round(100 * off), note };
  } else if (e.px) {
    const meas = { x: o.c.x - e.from.c.x, y: o.c.y - e.from.c.y };
    const off = Math.hypot(meas.x - e.px.x, meas.y - e.px.y) / Math.max(1e-9, Math.hypot(e.px.x, e.px.y));
    s._check = { action: `${la.type} ${la.dx}, ${la.dy}`, expected_px: { x: round(e.px.x), y: round(e.px.y) }, measured_px: { x: round(meas.x), y: round(meas.y) }, off_pct: round(100 * off), note: off > 0.3 ? 'more than 30 % off: the next move is recomputed from the new offset' : 'as expected' };
  }
}

// ---- stepping the intensity (measured on a Tundra, Micro spot 4, 290,000-590,000x, 14/12/2026) --------------------
// The beam size changes per unit of intensity grow with magnification (about 40 fields a unit at 13,000x, 700-1,600 at
// 370,000-590,000x): one jump to a predicted intensity lost the beam, steps of 0.1 of the field kept it. So every
// intensity move is at most 0.1 of the field over the slope of the side the beam is on (TemControl sends it as
// measurements.beam_map.max_intensity_step and refuses more than 1.5 x it), and between steps the beam is kept on the
// picture: more than 0.15 of the field off centre, beam shift first. A beam that slides sideways on intensity steps
// means a misaligned condenser (beam shift will not fix it). A beam gone after steps is walked back to where it was last
// seen (near 1.0 of the field it fills the picture and no edge fits: not lost).
const STEP_FOV = 0.1;
const RECENTRE_FOV = 0.15;
const SLIDE_FOV = 0.15;
const FILLED_FOV = 0.8;
function stepCap(s, cur) {
  const t = s._t || {};
  const bm = t.measurements && t.measurements.beam_map && typeof t.measurements.beam_map === 'object' ? t.measurements.beam_map : null;
  const given = bm && bm.max_intensity_step !== null && bm.max_intensity_step !== '' && Number.isFinite(Number(bm.max_intensity_step)) ? Number(bm.max_intensity_step) : null;
  if (given !== null && given > 0) return { cap: given, from: 'TemControl\'s max_intensity_step' };
  const mp = s.map;
  if (mp && mp.ka && mp.kb) {
    const side = cur && cur.I !== null && cur.I !== undefined && mp.xo !== null && mp.xo !== undefined ? (cur.I < mp.xo ? 'below' : 'above') : (s._side || 'above');
    const k = Math.abs(side === 'above' ? mp.ka : mp.kb);
    if (k > 0) return { cap: STEP_FOV / k, from: `0.1 of the field over the BEAM MAP's slope ${round(k, 1)} a unit (${side} crossover)` };
  }
  return null;
}
const p3 = v => Number(Number(v).toPrecision(3));
// a step size to 3 figures, rounded towards zero (never over the cap)
const p3down = (v) => {
  if (!v) return 0;
  const e = Math.floor(Math.log10(Math.abs(v))) - 2;
  return Math.sign(v) * Math.floor(Math.abs(v) / 10 ** e) * 10 ** e;
};
function stepRules(s, cur, nx) {
  const acts = s.spec.actions || [];
  const c = s.spec.done_check || {};
  if (!nx || !acts.includes('intensity_change')) return nx;
  const st = stepCap(s, cur);
  const a = nx.action && typeof nx.action === 'object' ? nx.action : null;
  const pts = sinceBreak(s);
  const prev = pts.filter(o => o.n < cur.n).slice(-1)[0];
  let out = nx;
  // gone after intensity steps: back towards where it was last seen, in steps
  if (st && !cur.beam && prev && (s.applied || []).slice(prev.n, cur.n).every(x => x.type === 'intensity_change' || x.type === 'none')) {
    const back = prev.int - cur.int;
    if (Math.abs(back) > 1e-9) {
      const dx = Math.sign(back) * Math.min(Math.abs(back), st.cap);
      return { action: { type: 'intensity_change', dx: Number(p3down(dx).toPrecision(3)), dy: 0 }, why: `no beam fitted, but it was seen ${prev.d >= FILLED_FOV ? `at ${round(prev.d, 2)} of the field: near 1.0 it fills the picture and no edge fits, so it is not lost` : 'a few steps ago'}: back towards where it was last seen, in steps of at most ${p3(st.cap)} (${st.from})` };
    }
  }
  if (!a || !['intensity_change', 'intensity_set'].includes(a.type)) return out;
  const diffraction = /diffraction/i.test(String(cur.mode || ''));
  // a beam that slid sideways on the last intensity step: the condenser
  let slideNote = '';
  if (cur.beam && prev && prev.c && (s.applied || []).slice(prev.n, cur.n).some(x => x.type === 'intensity_change') && (s.applied || []).slice(prev.n, cur.n).every(x => x.type === 'intensity_change' || x.type === 'none')) {
    const slid = Math.hypot((cur.c.x - prev.c.x) / cur.w, (cur.c.y - prev.c.y) / cur.h);
    if (slid > SLIDE_FOV) { s._slid = round(slid, 2); slideNote = `. The beam slid ${round(slid, 2)} of the field sideways on the last intensity step: the condenser looks misaligned (beam shift will not fix that); say so in the answer`; }
  }
  // keep the beam on the picture between intensity steps
  const canShift = acts.includes('beam_shift') || acts.includes('beam_shift_m');
  if (cur.beam && canShift && !diffraction && !['spread_centred', 'gun_shift_stable'].includes(c.kind)) {
    const off = Math.max(Math.abs(cur.off.x) / cur.w, Math.abs(cur.off.y) / cur.h);
    if (off > RECENTRE_FOV) { const sh = shiftTo(cur, `the beam is ${round(off, 2)} of the field off centre: back to the centre with beam shift before the next intensity step`, s); return { ...sh, why: sh.why + slideNote }; }
  }
  // an absolute jump far from here becomes a step towards it
  if (a.type === 'intensity_set' && st && cur.I !== null && cur.I !== undefined && Math.abs(a.dx - cur.I) > 1.5 * st.cap) {
    const dx = Math.sign(a.dx - cur.I) * st.cap;
    out = { ...nx, action: { type: 'intensity_change', dx: Number(p3down(dx).toPrecision(3)), dy: 0 }, why: `${nx.why}; never one jump: towards ${a.dx} in steps of at most ${p3(st.cap)} (${st.from})` };
    delete out.expect; delete out.computed;
  } else if (a.type === 'intensity_change' && st && Math.abs(a.dx) > st.cap * 1.0001) {
    const f = st.cap / Math.abs(a.dx);
    out = { ...nx, action: { ...a, dx: Number(p3down(Math.sign(a.dx) * st.cap).toPrecision(3)) }, why: `${nx.why}; in steps of at most ${p3(st.cap)} (${st.from}): this step, then the rest` };
    if (out.expect && out.expect.side === 'above' && out.expect.dd !== undefined) out.expect = { ...out.expect, dd: out.expect.dd * f }; else delete out.expect;
  }
  return slideNote ? { ...out, why: out.why + slideNote } : out;
}

function observe(s, t) {
  const c = s.spec.done_check;
  if (!handles(c)) return;
  const f = t.frames[t.frames.length - 1];
  const m = t.measurements || {};
  const W = num(m.picture_width) > 0 ? m.picture_width : f.width;
  const H = num(m.picture_height) > 0 ? m.picture_height : f.height;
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
  // the BEAM MAP belongs to this turn's settings: a turn without one has none (a new magnification not mapped yet)
  const mp = beamMapOf(t);
  const spotM = num(m.spot_size);
  s.map = mp && !(mp.spot !== null && mp.spot !== undefined && spotM !== null && spotM !== mp.spot) ? mp : null;
  // off the picture: TemControl's offset_fov (beyond +-0.5) and diameter_fov (above 1 for arcs) place the beam
  const offF = point(m.offset_fov);
  let centre = point(m.centroid); let radius = num(m.radius);
  if (!(centre && radius > 0) && offF && num(m.diameter_fov) > 0) { centre = { x: target.x + offF.x * W, y: target.y + offF.y * H }; radius = m.diameter_fov * W / 2; }
  const o = { I: num(m.intensity) !== null ? num(m.intensity) : num((t.state || {}).intensity), stable: m.stable === undefined || m.stable === null ? true : m.stable === true || m.stable === 'true', cur: num(m.screen_current_na), turn: t.turn, n: applied.length, int: sumOf(applied, 'intensity_change'), focus: sumOf(applied, 'focus_change'), mode: projectorMode(applied), spot: spotNow(s, t), conditions, tilt, w: W, h: H, max: num(m.camera_max), beam: !!(centre && radius > 0) };
  const sh = point(m.aperture_shadow);
  if (sh) { o.shadow = { x: sh.x, y: sh.y, r: num(m.aperture_shadow.radius), cb: point(m.aperture_shadow.central_beam) }; o.meas = true; }
  const ap = c.insert ? c : null;
  // Falcon results belong to the measure just made: taken only when the last action (none aside) was that measure
  const lastReal = [...applied].reverse().find(a => !['none', 'stop'].includes(a.type));
  const fresh = (type, key) => lastReal && lastReal.type === type && m[key] && typeof m[key] === 'object' && s[`${key}For`] !== applied.lastIndexOf(lastReal);
  if (fresh('falcon_measure', 'thon')) { o.thon = m.thon; o.meas = true; s.thonFor = applied.lastIndexOf(lastReal); }
  if (fresh('coma_measure', 'coma')) { o.coma = m.coma; o.meas = true; s.comaFor = applied.lastIndexOf(lastReal); }
  if (ap) { const i = Math.max(lastIndex(applied, ap.insert), lastIndex(applied, ap.retract)); o.inserted = i >= 0 && applied[i].type === ap.insert; }
  // MiCo: below 0.015 nA there is no beam (in the skills that find and focus the beam on the screen)
  if (o.cur !== null && o.cur < CURRENT_NONE_NA && ['centred_whole', 'spread_centred', 'gun_tilt_edges', 'gun_shift_stable'].includes(c.kind)) o.beam = false;
  if (o.beam) {
    o.r = radius;
    o.d = num(m.diameter_fov) > 0 ? m.diameter_fov : 2 * radius / W; // diameter / picture width (MiCo's diameter_fov)
    o.diam = 100 * o.d;                                     // % of the picture width
    o.c = centre;
    o.off = { x: centre.x - target.x, y: centre.y - target.y };
    o.offPct = 100 * Math.hypot(o.off.x, o.off.y) / W;
    // MiCo's FindBeam: the fit's centre in the middle 0.4 of the field (a current below 0.015 nA is no beam at all)
    o.visible = Math.abs(o.off.x) <= 0.2 * W && Math.abs(o.off.y) <= 0.2 * H;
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
  // was the last intensity move one the module worked out (for FocusBeam's "crossover passed" check)?
  const la = applied[applied.length - 1];
  s._computedLast = !!(s._lastPlan && la && la.type === 'intensity_change' && Math.abs(la.dx - s._lastPlan.dx) < 1e-9);
  s.obs = s.obs || [];
  checkExpect(s, o, applied);
  s.obs.push(o);
  if (s.obs.length > 300) s.obs.shift();
  s.track = facts(s, o);
  if (s.track && s.track.next) s.track.next = stepRules(s, o, s.track.next);
  const nx = s.track && s.track.next;
  s._lastPlan = nx && nx.computed && nx.action && typeof nx.action === 'object' ? nx.action : null;
  s._expect = s._lastPlan && nx.expect ? { ...nx.expect, action: nx.action, from: o } : null;
  if (nx) { delete nx.computed; delete nx.expect; }
}

// Pairs of observations with only corrector moves between them, both of the same kind (sameKind), for the
// corrector's effect: J (2 x 2, change of the error vector per unit of the move) by least squares; null until two
// moves in clearly different directions are measured.
function correctorMap(s, c, errorOf, sameKind) {
  const obs = (s.obs || []).filter(o => (o.beam || o.meas) && errorOf(o));
  let sxx = 0; let sxy = 0; let syy = 0; let ax = 0; let ay = 0; let bx = 0; let by = 0;
  let nxx = 0; let nxy = 0; let nyy = 0; // the same for the move directions only (sizes left out)
  for (let i = 1; i < obs.length; i++) {
    const a = obs[i - 1]; const b = obs[i];
    const between = s.applied.slice(a.n, b.n);
    if (!between.length || between.some(x => x.type !== c.corrector && !(c.passive || []).includes(x.type)) || !sameKind(a, b)) continue;
    const m = between.filter(x => x.type === c.corrector).reduce((acc, x) => ({ dx: acc.dx + x.dx, dy: acc.dy + x.dy }), { dx: 0, dy: 0 });
    const ea = errorOf(a); const eb = errorOf(b);
    const ddx = eb.x - ea.x; const ddy = eb.y - ea.y;
    sxx += m.dx * m.dx; sxy += m.dx * m.dy; syy += m.dy * m.dy;
    const L2 = m.dx * m.dx + m.dy * m.dy;
    if (L2 > 0) { nxx += m.dx * m.dx / L2; nxy += m.dx * m.dy / L2; nyy += m.dy * m.dy / L2; }
    ax += ddx * m.dx; ay += ddx * m.dy; bx += ddy * m.dx; by += ddy * m.dy;
  }
  const det = sxx * syy - sxy * sxy;
  // known once moves in clearly different directions were measured (one large move does not hide a small one)
  if (!(det > 0) || !(nxx * nyy - nxy * nxy > 0.05 * (nxx + nyy) ** 2)) return null;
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
  const digits = lim.max <= 0.001 ? 6 : (lim.max < 1 ? 4 : 2);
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
      if (s.applied.slice(F.n, o.n).some(a => SHIFTS.includes(a.type))) continue;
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
// The aperture error in um still left, once the aperture's effect (J) is measured; else null. MiCo's concentric test:
// the spread beam's centre against the focused beam's centre of the same round (not against the picture centre,
// which also holds where beam shift left the beam).
const concentric = st => ({ x: st.S.c.x - st.F.c.x, y: st.S.c.y - st.F.c.y });
function c2Um(s, st) {
  const c = s.spec.done_check;
  if (!c.um || !st.S || !st.F) return null;
  const J = correctorMap(s, c, o => (st.inBand(o) ? o.off : null), (a, b) => Math.abs(a.int - b.int) < 1e-9);
  if (!J) return null;
  const det = J[0][0] * J[1][1] - J[0][1] * J[1][0];
  const e = concentric(st);
  return Math.hypot((J[1][1] * e.x - J[0][1] * e.y) / det, (-J[1][0] * e.x + J[0][0] * e.y) / det);
}
// The steepest one-sided slope of diameter (fraction) over intensity seen so far (for the computed spread move)
function slopeOf(s) {
  const pts = sinceBreak(s);
  let k = null;
  for (let i = 1; i < pts.length; i++) {
    const dI = pts[i].int - pts[i - 1].int; const dd = pts[i].d - pts[i - 1].d;
    if (Math.abs(dI) > 1e-9 && Math.abs(dd) >= 0.02 && (k === null || Math.abs(dd / dI) > k)) k = Math.abs(dd / dI);
  }
  return k;
}
function c2Next(s, cur) {
  const c = s.spec.done_check;
  const st = c2State(s);
  if (!cur.beam) return findBeam(s, cur);
  const um = c2Um(s, st);
  if (st.F && st.S && st.S.offPct <= c.percent && (!c.um || (um !== null && um <= c.um))) return { action: 'done', why: `in this round the focused beam was centred and the spread beam is centred${um === null ? '' : ` (aperture ${round(um, 2)} um off)`}` };
  if (st.F && st.S && cur === st.S && c.um && (um === null || um > c.um)) {
    // the aperture's effect must be measured (two trial moves) before its error in um is known
    return correctorMove(s, c, concentric(st), o => (st.inBand(o) ? o.off : null), (a, b) => Math.abs(a.int - b.int) < 1e-9, 2);
  }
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
        ? shiftTo(cur, 'centre the focused beam', s)
        : intensityStep(st.dir * (s.map ? (c.spread / 100) / s.map.ka : 0.02), `the focused beam is centred: spread it (always the same way${s.map ? ', worked out from the BEAM MAP' : ''})`);
    }
    // far from focus: a move worked out from the measured diameters, to just short of focus (a twelfth of the spread)
    if (cur.diam > c.spread / 4 && !st.bracketed) {
      const f = intensityPlan(s, cur, c.spread / 1200, 0, 'towards focus');
      if (f) return f;
    }
    const size = s.map ? 0.001 : 0.005; // with the BEAM MAP's slopes (about 0.04 of the field per 0.001), small steps
    if (st.bracketed && Math.abs(st.best.int - cur.int) > 1e-9) return intensityStep(clamp(st.best.int - cur.int, -0.02, 0.02), 'back to the smallest beam (focus)');
    if (st.bracketed) {
      // on the smallest beam, but it is not small: crossover lies between this and its neighbours on the V
      const below = st.round.filter(o => o.int < cur.int - 1e-9).sort((p, q) => q.int - p.int)[0];
      const above = st.round.filter(o => o.int > cur.int + 1e-9).sort((p, q) => p.int - q.int)[0];
      const k = slopeOf(s);
      if (below && above && k) {
        const other = below.d > above.d ? above : below; // the neighbour nearer crossover
        const ic = (cur.int + other.int) / 2 + (cur.d - other.d) / (2 * k) * Math.sign(other.int - cur.int);
        const cap = ((s.spec.action_limits || {}).intensity_change || { max: 0.02 }).max;
        const dx = clamp(ic - cur.int, -cap, cap);
        if (Math.abs(dx) >= 0.0005) return intensityStep(dx, 'crossover lies between the two sides measured: to where the two sides of the V meet');
      }
    }
    if (!prev) return intensityStep(-st.dir * size, 'towards focus (the smallest beam)');
    const way = Math.sign(cur.int - prev.int);
    if (cur.r < prev.r) return intensityStep(way * size, 'the beam got smaller: on towards focus, a little past it');
    if (cur === st.best || cur.r < 1.3 * st.rmin) return intensityStep(way * size, 'a little past focus, to be sure it is the smallest');
    return intensityStep(-way * size, 'the beam got larger: back towards focus');
  }
  // focused and centred in this round: spread to the band
  if (cur.diam < c.spread - 5) {
    const k = slopeOf(s);
    const cap = ((s.spec.action_limits || {}).intensity_change || { max: 0.02 }).max;
    const dx = k ? clamp(st.dir * (c.spread / 100 - cur.d) / k, -cap, cap) : st.dir * Math.min(cap, 0.02);
    return { ...intensityStep(dx, `spread the beam to ${c.spread} % of the width (always the same way${k ? ', worked out from the measured slope' : ''})`), computed: true };
  }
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
  if (cur.offPct > 25) return shiftTo(cur, 'centre the beam', s);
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
// The full offset in one move. With the BEAM MAP's beam-shift matrix (px of the picture per metre of beam shift) and
// beam_shift_m among the skill's actions: metres = inverse matrix x (-offset px), within the skill's beam_shift_m
// limit (same direction, shorter); otherwise beam_shift in px (TemControl converts).
function shiftTo(cur, why, s) {
  const M = s && s.map && s.map.M;
  if (M && (s.spec.actions || []).includes('beam_shift_m')) {
    const det = M.xx * M.yy - M.xy * M.yx;
    if (Math.abs(det) > 0) {
      const px = { x: -cur.off.x, y: -cur.off.y };
      let v = { x: (M.yy * px.x - M.xy * px.y) / det, y: (-M.yx * px.x + M.xx * px.y) / det };
      const lim = ((s.spec.action_limits || {}).beam_shift_m || TEM_ACTIONS.beam_shift_m.limit).max;
      const big = Math.max(Math.abs(v.x), Math.abs(v.y));
      const cut = big > lim ? lim / big : 1;
      v = { x: v.x * cut, y: v.y * cut };
      return { action: { type: 'beam_shift_m', dx: Number(v.x.toPrecision(4)), dy: Number(v.y.toPrecision(4)) }, why: `${why} (BEAM MAP matrix${cut < 1 ? `; ${lim * 1e6} um a move at most: this part, then the rest` : ''})`, computed: true, expect: { px: { x: px.x * cut, y: px.y * cut } } };
    }
  }
  return { action: { type: 'beam_shift', dx: round(-cur.off.x, 1), dy: round(-cur.off.y, 1) }, why };
}
const SHIFTS = ['beam_shift', 'beam_shift_m'];
// Intensity moves worked out from the measured diameters (MiCo's FocusBeam): the diameter is linear in the intensity on
// one side of crossover, so the two latest points give the intensity for the target (secant). The first move is a
// trial of a quarter of the intensity limit; when the diameter did not change, the step is halved in the same
// direction; when a computed move left the beam further from the target than before (crossover passed), half of it
// is taken back. Never more than the skill's intensity limit.
function sinceBreak(s) {
  const applied = s.applied || [];
  const from = Math.max(...['spot_size_set', 'projector_mode', 'magnification_step'].map(a => lastIndex(applied, a)));
  return (s.obs || []).filter(o => o.beam && o.n > from);
}
function intensityPlan(s, cur, target, tol, why) {
  if (Math.abs(cur.d - target) <= tol) return null;
  const cap = ((s.spec.action_limits || {}).intensity_change || { max: 0.02 }).max;
  if (s.map && s.map.ka && s.map.kb) {
    // BEAM MAP: diameter = slope x (intensity - crossover) on each side; the target is reached on the side above
    // crossover. The side: from the absolute intensity when TemControl sends it, else from what the moves did.
    const mp = s.map;
    const side = cur.I !== null && cur.I !== undefined ? (cur.I < mp.xo ? 'below' : 'above') : (s._side || 'above');
    const k = (s._kEff && s._kEff[side]) || (side === 'above' ? mp.ka : mp.kb);
    let dx; let how;
    if (side === 'above') { dx = (target - cur.d) / k; how = `on the side above crossover: (${target} - ${round(cur.d, 3)}) / ${round(k, 2)} a unit of intensity`; } else {
      dx = cur.d / Math.abs(k) + target / mp.ka; how = `below crossover: through crossover (${round(cur.d / Math.abs(k), 4)}) and up to ${target} on the side above`;
    }
    dx = clamp(dx, -cap, cap);
    if (Math.abs(dx) < 0.00005) return null;
    return { action: { type: 'intensity_change', dx: Number(dx.toPrecision(3)), dy: 0 }, why: `${why}: from the BEAM MAP, ${how}`, computed: true, expect: { dd: side === 'above' ? dx * k : target - cur.d, side } };
  }
  const pts = sinceBreak(s);
  const prev = [...pts].reverse().find(o => o.n < cur.n && Math.abs(o.int - cur.int) > 1e-9);
  let dx; let how;
  if (!prev) { dx = Math.min(0.002, cap / 4); how = 'a small trial step (the slope is learnt from it)'; } else {
    const dI = cur.int - prev.int; const dd = cur.d - prev.d;
    if (Math.abs(dd) < 0.01) { dx = dI / 2; how = 'nothing changed: half the step, the same way'; } else if (Math.abs(cur.d - target) > Math.abs(prev.d - target) + 0.02 && s._computedLast) {
      dx = -dI / 2; how = 'further from the target than before (crossover passed): half of the last move back';
    } else { dx = (target - cur.d) * dI / dd; how = 'worked out from the two latest diameters (linear on one side of crossover)'; }
  }
  dx = clamp(dx, -cap, cap);
  if (Math.abs(dx) < 0.0005) dx = Math.sign(dx || 1) * 0.0005;
  return { action: { type: 'intensity_change', dx: round(dx, 4), dy: 0 }, why: `${why}: ${how}`, computed: !!prev };
}
// No beam fitted: a beam size or position problem, never exposure. Without a BEAM MAP: intensity to +-0.02, +-0.04,
// +-0.06, +-0.1, +-0.2 from where the search began (moves within the skill's limit), then the operator.
function findBeam(s, cur) {
  const cap = ((s.spec.action_limits || {}).intensity_change || { max: 0.02 }).max;
  const applied = s.applied || [];
  if (s.map && s.map.it !== null && (s.spec.actions || []).includes('intensity_set')) {
    // no edge visible: no scan; the BEAM MAP's intensity for 0.3 of the field, once, then the operator
    const seenAt = [...(s.obs || [])].reverse().find(o => o.beam);
    const since = applied.slice(seenAt ? seenAt.n : 0);
    const setAt = since.findIndex(a => a.type === 'intensity_set' && Math.abs(a.dx - s.map.it) < 0.0005);
    if (setAt >= 0) {
      // still nothing at 0.3 of the field: the beam may lie off the picture; one move to about 1.5 of the field (from the
      // map) so that its edge reaches the picture, then centre it and set the size; after that, the operator
      const spread = 1.5; const dx = (spread - 0.3) / s.map.ka;
      // (walked in steps: the move still to go)
      const walked = since.slice(setAt + 1).filter(a => a.type === 'intensity_change').reduce((n, a) => n + a.dx, 0);
      if (walked < dx - 1e-9) return { action: { type: 'intensity_change', dx: Number((dx - walked).toPrecision(3)), dy: 0 }, why: `nothing at the BEAM MAP's intensity: the beam may be off the picture; spread it to about ${spread} of the field (from the map) so its edge shows` };
      return { action: null, why: `no beam at the BEAM MAP's intensity ${s.map.it}, nor spread to 1.5 of the field: stop for the operator (valves, screen, blanker, magnification?)` };
    }
    return { action: { type: 'intensity_set', dx: s.map.it, dy: 0 }, why: `nothing seen: the BEAM MAP's intensity for 0.3 of the field (${s.map.it}); no scan` };
  }
  const seen = [...(s.obs || [])].reverse().find(o => o.beam);
  const from = seen ? seen.n : 0;
  // the search points reached so far (a move longer than the limit is made in parts and counts once reached)
  const moves = applied.slice(from).filter(a => a.type === 'intensity_change');
  const reached = [0]; let now = 0;
  for (const a of moves) { now += a.dx; reached.push(now); }
  const offs = [0.02, -0.02, 0.04, -0.04, 0.06, -0.06, 0.1, -0.1, 0.2, -0.2].filter(v => Math.abs(v) <= 10 * cap);
  const next = offs.find(v => !reached.some(r => Math.abs(r - v) < 1e-4));
  if (next === undefined) return { action: null, why: 'no beam found at any intensity tried: stop for the operator (valves, screen, blanker?)' };
  return { action: { type: 'intensity_change', dx: round(clamp(next - now, -cap, cap), 4), dy: 0 }, why: `no beam fitted: a beam size or position problem: intensity ${next > 0 ? '+' : ''}${next} from the start of the search` };
}
// MiCo's Smart Alignments: FindBeam (visible: the centre in the middle 0.4 of the field), FocusBeam (intensity to
// the diameter target, at most a few computed moves), CenterBeam (one beam_shift for the full offset, then a check).
function centreNext(s, cur) {
  const c = s.spec.done_check;
  if (!cur.beam) return findBeam(s, cur);
  // big or off the picture: centre with beam shift first, then set the size (TemControl's rule)
  if (cur.d > 1 || Math.abs(cur.off.x) > 0.5 * cur.w || Math.abs(cur.off.y) > 0.5 * cur.h) return shiftTo(cur, `the beam is ${cur.d > 1 ? 'larger than the field' : 'off the picture'}: centre it with beam shift first, then set the size`, s);
  if (!cur.visible) return shiftTo(cur, 'FindBeam: the beam centre is outside the middle 0.4 of the field: shift it to the centre', s);
  const focusMoves = (s.applied || []).filter(a => a.type === 'intensity_change').length;
  if (c.size && focusMoves < (stepCap(s, cur) ? 20 : 6)) {
    const f = intensityPlan(s, cur, c.size, c.sizeTol, `FocusBeam: the diameter to ${c.size} of the field`);
    if (f) return f;
  }
  if (!cur.whole) return intensityPlan(s, cur, 0.3, 0.05, 'part of the beam is off the picture: make it smaller') || shiftTo(cur, 'bring the whole beam in', s);
  if (cur.offPct > c.percent) return shiftTo(cur, 'CenterBeam: one beam shift for the full offset, then a check picture', s);
  if (!cur.stable) return { action: { type: 'none', dx: 0, dy: 0 }, why: 'the measurement is not stable yet: a new frame' };
  return { action: 'done', why: 'checked: the whole beam is on the picture and centred' };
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
  if (!cur.beam) return findBeam(s, cur);
  if (Math.abs(cur.diam - c.size) > 15) return intensityPlan(s, cur, c.size / 100, 0.15, `bring the beam to about ${c.size} % of the width`);
  if (cur.offPct > 5) return shiftTo(cur, 'centre the beam', s);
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

// ---- gun-tilt, MiCo's way: edge to edge on the screen current ------------------------------------------
// One side of a scan along axis a: coarse steps out until the current falls below lim, then bisection until the edge
// lies between two points at most res apart (near a hint from the pass before: probe hint +- res/2 first).
function sideOf(P, a, pk, lim, dir, c, hint) {
  const beyond = P.filter(o => dir * (o.tilt[a] - pk.tilt[a]) > 1e-12);
  const out = beyond.filter(o => o.cur < lim).sort((p, q) => dir * (p.tilt[a] - q.tilt[a]))[0];
  const farthest = Math.max(...P.map(o => dir * o.tilt[a])) * dir;
  if (!out) {
    const h = hint !== null && hint !== undefined ? hint + dir * c.res / 2 : null;
    return { edge: null, target: h !== null && dir * (h - farthest) > c.res / 4 ? h : farthest + dir * c.step, why: 'coarse' };
  }
  const ins = [pk, ...beyond.filter(o => o.cur >= lim && dir * (o.tilt[a] - out.tilt[a]) < 0)].sort((p, q) => dir * (q.tilt[a] - p.tilt[a]))[0];
  const gap = Math.abs(out.tilt[a] - ins.tilt[a]);
  if (gap > c.res + 1e-9) {
    const h = hint !== null && hint !== undefined ? hint - dir * c.res / 2 : null;
    const between = v => dir * (v - ins.tilt[a]) > c.res / 4 && dir * (out.tilt[a] - v) > c.res / 4;
    return { edge: null, target: h !== null && between(h) ? h : (ins.tilt[a] + out.tilt[a]) / 2, why: 'bisect', bracket: [ins.tilt[a], out.tilt[a]] };
  }
  return { edge: ins.tilt[a] + (out.tilt[a] - ins.tilt[a]) * (ins.cur - lim) / (ins.cur - out.cur), bracket: [ins.tilt[a], out.tilt[a]] };
}
function scanOf(P, a, c, hints) {
  if (!P.length) return { pk: null };
  let pk = P[0];
  for (const o of P) if (o.cur > pk.cur) pk = o;
  if (pk.cur < CURRENT_VISIBLE_NA) return { pk, weak: true };
  const lim = c.level * pk.cur;
  const plus = sideOf(P, a, pk, lim, 1, c, hints && hints.plus);
  const minus = plus.edge === null ? null : sideOf(P, a, pk, lim, -1, c, hints && hints.minus);
  const mid = plus.edge !== null && minus && minus.edge !== null ? (plus.edge + minus.edge) / 2 : null;
  return { pk, lim, plus, minus, mid };
}
// Replays the session: passes of an x scan then a y scan; each scan ends once the tilt was measured at its middle.
function edgeState(s) {
  const c = s.spec.done_check;
  const obs = (s.obs || []).filter(o => o.cur !== null);
  const tol = c.res / 20;
  const st = { passes: [], pass: null, done: false };
  if (!obs.length) return st;
  let pass = { n: 1, axis: 'x', start: { ...obs[0].tilt }, from: 0, base: obs[0].tilt.y, hints: {}, res: {} };
  for (let i = 0; i < obs.length; i++) {
    const a = pass.axis; const b = a === 'x' ? 'y' : 'x';
    const base = pass.base;
    const P = obs.slice(pass.from, i + 1).filter(o => Math.abs(o.tilt[b] - base) <= tol);
    const sc = scanOf(P, a, c, pass.hints[a]);
    pass.scan = sc;
    if (sc.mid === null || sc.mid === undefined || Math.abs(obs[i].tilt[a] - sc.mid) > tol || Math.abs(obs[i].tilt[b] - pass.base) > tol) continue;
    pass.res[a] = { minus: sc.minus.edge, plus: sc.plus.edge, mid: sc.mid, um: Math.abs(sc.mid - pass.start[a]) * c.mPer * 1e6, peak: sc.pk.cur };
    if (a === 'x') { pass = { ...pass, axis: 'y', from: i, base: sc.mid, scan: null }; pass.start = { ...pass.start, y: obs[i].tilt.y }; continue; }
    st.passes.push(pass);
    const hints = { x: { plus: pass.res.x.plus, minus: pass.res.x.minus }, y: { plus: pass.res.y.plus, minus: pass.res.y.minus } };
    pass = { n: pass.n + 1, axis: 'x', start: { ...obs[i].tilt }, from: i, base: obs[i].tilt.y, hints, res: {} };
  }
  // the scan in progress, from every point measured since it began (a scan that just began has its first point)
  { const b = pass.axis === 'x' ? 'y' : 'x'; const base = pass.base; pass.scan = scanOf(obs.slice(pass.from).filter(o => Math.abs(o.tilt[b] - base) <= tol), pass.axis, c, pass.hints[pass.axis]); }
  st.pass = pass;
  const last = st.passes[st.passes.length - 1];
  const cur = obs[obs.length - 1];
  const lim = c.um / (c.mPer * 1e6);                       // 20 um in units of gun tilt
  st.last = last || null;
  st.done = !!(last && last.res.x.um <= c.um && last.res.y.um <= c.um && Math.abs(cur.tilt.x - last.res.x.mid) <= lim && Math.abs(cur.tilt.y - last.res.y.mid) <= lim);
  return st;
}
function edgeNext(s, cur) {
  const c = s.spec.done_check;
  if (cur.cur === null) return { action: null, why: 'TemControl sends no screen_current_na: the gun tilt is aligned on the screen current; stop for the operator' };
  if (cur.beam && cur.offPct > 15) return shiftTo(cur, 'the gun tilt moved the beam: shift it back to the centre (nullify the shift)', s);
  const st = edgeState(s);
  if (st.done) return { action: 'done', why: `misalignment ${round(st.last.res.x.um, 1)} um in x and ${round(st.last.res.y.um, 1)} um in y, below ${c.um} um, the tilt at the middles` };
  const p = st.pass; const a = p.axis; const b = a === 'x' ? 'y' : 'x';
  const sc = p.scan || { pk: null };
  let target; let why;
  if (!sc.pk) { target = cur.tilt[a]; why = 'measure here first'; } else if (sc.weak) {
    // no current through the aperture yet: search around the scan's start, x then y, a coarse step at a time
    const tried = (s.obs || []).filter(o => o.cur !== null).map(o => o.tilt[a]);
    const offs = []; for (let k = 1; k * c.step <= 0.05; k++) offs.push(k * c.step, -k * c.step);
    const nextOff = offs.find(v => !tried.some(t => Math.abs(t - (p.start[a] + v)) < c.res / 2));
    if (nextOff === undefined) return { action: null, why: `the screen current stays below ${CURRENT_VISIBLE_NA} nA within 0.05 of the start: gun_restore, then stop for the operator` };
    target = p.start[a] + nextOff; why = `the screen current is below ${CURRENT_VISIBLE_NA} nA: search ${a} for the aperture`;
  } else {
    const side = sc.plus.edge === null ? sc.plus : (sc.minus.edge === null ? sc.minus : null);
    if (side) {
      const dirWord = side === sc.plus ? 'up' : 'down';
      target = side.target;
      why = side.why === 'coarse' ? `pass ${p.n}: scan ${a} ${dirWord} (coarse) until the current falls below ${c.level} of its highest` : `pass ${p.n}: bisect the ${a} edge (${dirWord} side) between ${round(side.bracket[0], 6)} and ${round(side.bracket[1], 6)}`;
    } else { target = sc.mid; why = `pass ${p.n}: set ${a} to the middle of its edges (${round(sc.minus.edge, 6)} and ${round(sc.plus.edge, 6)}): misalignment ${round(Math.abs(sc.mid - p.start[a]) * c.mPer * 1e6, 1)} um`; }
  }
  if (Math.abs(target) > 0.05) return { action: null, why: `the ${a} edge is not found within 0.05 of the start: gun_restore, then stop for the operator` };
  const want = { [a]: target, [b]: p.base };
  const dx = clamp(want.x - cur.tilt.x, -0.005, 0.005); const dy = clamp(want.y - cur.tilt.y, -0.005, 0.005);
  if (Math.abs(dx) < 1e-7 && Math.abs(dy) < 1e-7) return { action: { type: 'none', dx: 0, dy: 0 }, why: 'measure here (a new frame at this tilt)' };
  return { action: { type: 'gun_tilt_change', dx: round(dx, 6), dy: round(dy, 6) }, why };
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
      if (s.applied.slice(R.n, o.n).some(a => SHIFTS.includes(a.type))) continue;
      T = o;
    }
  }
  const moved = R && T ? 100 * Math.hypot(T.c.x - R.c.x, T.c.y - R.c.y) / T.w : null;
  return { R, T, moved };
}
function shiftNext(s, cur, t) {
  const c = s.spec.done_check;
  if (!cur.beam) return findBeam(s, cur);
  const st = shiftState(s);
  const back = s.startSpot !== null && s.startSpot !== undefined ? s.startSpot : c.ref;
  if (st.moved !== null && st.moved <= c.percent) {
    return cur.spot === back ? { action: 'done', why: `stable: centred at spot ${c.ref}, moves ${round(st.moved, 2)} % at spot ${c.test}, spot back at the start` } : { action: { type: 'spot_size_set', dx: back, dy: 0 }, why: 'stable: spot size back to where it started, then done' };
  }
  if (cur.spot !== c.ref && cur.spot !== c.test) return { action: { type: 'spot_size_set', dx: c.ref, dy: 0 }, why: `spot ${c.ref}, the reference` };
  // MiCo: at each spot size the beam is found, centred and focused before the positions are compared
  // (TemControl runs MiCo's FocusBeam to 0.3 itself: nothing to do when the beam is already about that size)
  if (cur.d > 0.35 && (cur.spot === c.ref || cur.spot === c.test)) {
    const f = intensityPlan(s, cur, 0.3, 0.05, 'focus the beam (diameter to about 0.3 of the field)');
    if (f) return f;
  }
  if (cur.spot === c.ref) {
    if (cur.offPct > c.percent) return shiftTo(cur, `centre the beam at spot ${c.ref} with beam shift`, s);
    return { action: { type: 'spot_size_set', dx: c.test, dy: 0 }, why: `centred at spot ${c.ref}: now spot ${c.test}` };
  }
  // at the test spot: if a centred reference is in this round, correct the move with the gun shift, else back to it
  if (!st.R) return { action: { type: 'spot_size_set', dx: c.ref, dy: 0 }, why: `back to spot ${c.ref} to centre it with beam shift` };
  const err = { x: cur.c.x - st.R.c.x, y: cur.c.y - st.R.c.y };
  const isTest = o => (o.spot === c.test ? o.off : null);
  return correctorMove(s, c, err, isTest, (a, b) => a.spot === c.test && b.spot === c.test, 0.00005);
}

// ---- objective aperture: its shadow centred on the central beam, in diffraction --------------------------
// the shadow's centre minus the central beam's (aperture_shadow.central_beam, else the fitted centroid)
const shadowErr = (o) => {
  const cb = o.shadow && (o.shadow.cb || (o.beam ? o.c : null));
  return cb && o.inserted && o.mode === 'Diffraction' ? { x: o.shadow.x - cb.x, y: o.shadow.y - cb.y } : null;
};
function apState(s) {
  const c = s.spec.done_check;
  const applied = s.applied || [];
  const lastMove = lastIndex(applied, c.corrector);
  const seen = (s.obs || []).some(o => o.shadow);
  const after = (s.obs || []).filter(o => o.n > lastMove && shadowErr(o));
  const latest = after.length ? after[after.length - 1] : null;
  const pct = latest ? 100 * Math.hypot(shadowErr(latest).x, shadowErr(latest).y) / latest.w : null;
  // centred: measured within the tolerance since the last move
  return { seen, pct, centred: pct !== null && pct <= c.percent };
}
// No aperture_shadow (TemControl sends it only when the shadow is sharp and round): if it was lost right after an
// aperture move, that move back; else focus steps to sharpen the edge (+1, -1, +2, -2, +3, -3 um around where the
// search began), then one camera length step, then the operator.
function shadowSearch(s, c) {
  const applied = s.applied || [];
  const obs = s.obs || [];
  const lastSeen = [...obs].reverse().find(o => o.shadow);
  const lastReal = [...applied].reverse().find(a => !['none', 'stop'].includes(a.type));
  if (lastSeen && lastReal && lastReal.type === c.corrector && applied.lastIndexOf(lastReal) === lastSeen.n) {
    return { action: { type: c.corrector, dx: -lastReal.dx, dy: -lastReal.dy }, why: 'the shadow was lost after the last aperture move: move back' };
  }
  const from = Math.max(lastSeen ? lastSeen.n : -1, lastIndex(applied, c.insert), lastIndex(applied, 'projector_mode'), lastIndex(applied, 'magnification_step'));
  const steps = applied.slice(Math.max(0, from)).filter(a => a.type === 'focus_change');
  const offs = [1e-6, -1e-6, 2e-6, -2e-6, 3e-6, -3e-6];
  const now = steps.reduce((n, a) => n + a.dx, 0);
  if (steps.length < offs.length) return { action: { type: 'focus_change', dx: Number((offs[steps.length] - now).toPrecision(3)), dy: 0 }, why: `no aperture shadow measured (not sharp or round): focus to sharpen its edge (${offs[steps.length] * 1e6} um from where the search began)` };
  if (lastIndex(applied, 'magnification_step') < 0) return { action: { type: 'magnification_step', dx: -1, dy: 0 }, why: 'no shadow at any focus: a shorter camera length, then focus again' };
  return { action: null, why: 'no aperture shadow measured after the focus search: stop for the operator (is the aperture in, the shadow on the picture?)' };
}
function apNext(s, cur, t) {
  const c = s.spec.done_check;
  const st = apState(s);
  if (st.centred && !cur.inserted && cur.mode === 'Imaging' && notDone(s) === null) return { action: 'done', why: 'aperture out and Imaging' };
  if (st.centred) {
    if (cur.inserted) return { action: { type: c.retract, dx: 0, dy: 0 }, why: `centred (${round(st.pct, 2)} % of the width): take the aperture out` };
    return { action: { type: 'projector_mode', dx: 0, dy: 0, field: 'Imaging' }, why: 'centred and out: back to Imaging' };
  }
  const e = exposureKnown(s, t);
  if (cur.mode !== 'Diffraction' && (e === null || e > SAFE_DIFFRACTION_EXPOSURE_MS)) {
    if ((s.spec.actions || []).includes('exposure')) return { action: { type: 'exposure', dx: 1, dy: 0 }, why: `exposure at most ${SAFE_DIFFRACTION_EXPOSURE_MS} ms before diffraction` };
    return { action: null, why: `TemControl's exposure_ms is ${e === null ? 'not sent' : `${e} ms`}: diffraction needs it at ${SAFE_DIFFRACTION_EXPOSURE_MS} ms or less (TemControl exposes automatically); stop for the operator` };
  }
  if (!cur.inserted) return { action: { type: c.insert, dx: 0, dy: 0 }, why: 'put the aperture in' };
  if (cur.mode !== 'Diffraction') return { action: { type: 'projector_mode', dx: 0, dy: 0, field: 'Diffraction' }, why: 'diffraction, to see the aperture shadow' };
  if (!cur.shadow) return shadowSearch(s, c);
  return correctorMove(s, c, shadowErr(cur), shadowErr, () => true, 2);
}

// ---- fine alignment over carbon: Thon-ring astigmatism and coma-free ---------------------------------------
const PASSIVE = ['falcon_measure', 'coma_measure', 'none', 'stop'];
const thonErr = (o) => {
  const t = o.thon;
  if (!t || t.ok === false || num(t.astigmatism_m) === null || num(t.astigmatism_angle_deg) === null) return null;
  const a = 2 * t.astigmatism_angle_deg * Math.PI / 180;
  return { x: t.astigmatism_m * Math.cos(a), y: t.astigmatism_m * Math.sin(a) };
};
const comaErr = o => (o.coma && o.coma.ok !== false && num(o.coma.defocus_diff_x_m) !== null && num(o.coma.defocus_diff_y_m) !== null ? { x: o.coma.defocus_diff_x_m, y: o.coma.defocus_diff_y_m } : null);
const thonGood = (t, astig, fit) => !!t && t.ok !== false && num(t.astigmatism_m) !== null && t.astigmatism_m < astig && num(t.astigmatism_fit_error) !== null && t.astigmatism_fit_error < fit;
function fineState(s) {
  const c = s.spec.done_check;
  const applied = s.applied || [];
  const obs = s.obs || [];
  const changedSince = i => applied.slice(i).some(a => !PASSIVE.includes(a.type));
  const T = [...obs].reverse().find(o => o.thon) || null;
  const C = [...obs].reverse().find(o => o.coma) || null;
  const ins = Math.max(lastIndex(applied, c.insert), lastIndex(applied, c.retract));
  const aperture = ins < 0 ? 'not changed in this session' : (applied[ins].type === c.insert ? 'inserted' : 'retracted');
  const comaOkAt = [...obs].reverse().find(o => o.coma && comaErr(o) && Math.abs(o.coma.defocus_diff_x_m) < c.coma && Math.abs(o.coma.defocus_diff_y_m) < c.coma && !applied.slice(o.n).some(a => a.type === 'coma_free_change' || a.type === 'alignments_restore')) || null;
  const firstOut = applied.findIndex(a => a.type === c.retract);
  const stage1 = firstOut >= 0 && obs.some(o => o.thon && o.inserted === false && o.n > firstOut && thonGood(o.thon, c.astig, c.fit));
  const stage2 = !!comaOkAt && obs.some(o => o.thon && o.inserted === false && o.n > comaOkAt.n && thonGood(o.thon, c.astig / 2, c.fit));
  return { T, C, Tfresh: !!T && !changedSince(T.n), Cfresh: !!C && !changedSince(C.n), aperture, comaOk: !!comaOkAt, stage1, stage2 };
}
const STIG = { corrector: 'stigmator_change', field: 'Objective', passive: PASSIVE };
const COMA = { corrector: 'coma_free_change', passive: PASSIVE };
function fineNext(s) {
  const c = s.spec.done_check;
  const st = fineState(s);
  const applied = s.applied || [];
  const act = (type, dx = 0, dy = 0, extra = {}) => ({ type, dx, dy, ...extra });
  if (lastIndex(applied, c.retract) < 0) return { action: act(c.retract), why: 'step 1: the objective aperture out' };
  if (st.aperture === 'inserted' && !st.stage2) return { action: act(c.retract), why: 'the aperture goes in only after coma-free and the second stigmation' };
  const comaStep = () => {
    if (!st.Cfresh) return { action: act('coma_measure'), why: 'step 2: measure the coma (beam tilt +-x, +-y)' };
    const mv = correctorMove(s, COMA, comaErr(st.C), comaErr, () => true, 0.0005);
    return { ...mv, why: `step 2: coma defocus differences ${Number(st.C.coma.defocus_diff_x_m.toPrecision(3))}, ${Number(st.C.coma.defocus_diff_y_m.toPrecision(3))} m, to below ${c.coma}: ${mv.why}` };
  };
  // coma-free needs no Thon measure between its moves
  if (st.stage1 && !st.comaOk && st.aperture === 'retracted') return comaStep();
  if (!st.Tfresh) return { action: act('falcon_measure'), why: 'measure (Thon rings) after the last change' };
  const t = st.T.thon;
  if (t.ok === false || num(t.defocus_m) === null) {
    const tries = (s.obs || []).filter(o => o.thon && (o.thon.ok === false || num(o.thon.defocus_m) === null) && o.n > lastIndex(applied, 'focus_change')).length;
    if (tries >= 2 || applied.filter(a => a.type === 'focus_change').length >= 6) return { action: null, why: `no Thon-ring fit (${t.error || 'not ok'}): stop for the operator (screen out, carbon in view, illuminated area at least 0.5 um)` };
    return tries >= 1 ? { action: act('focus_change', -5e-7), why: 'no Thon-ring fit: more underfocus' } : { action: act('falcon_measure'), why: 'no Thon-ring fit: measure once more' };
  }
  const d = Math.abs(t.defocus_m);
  if (d < 0.6e-6 || d > 1.6e-6) {
    // which way: from the last two Thon fits with only focus changes between (|defocus| growing as the focus goes up:
    // over focus, so go through focus)
    const fo = (s.obs || []).filter(o => o.thon && num(o.thon.defocus_m) !== null);
    let over = false;
    for (let i = fo.length - 1; i > 0; i--) {
      const between = applied.slice(fo[i - 1].n, fo[i].n);
      if (between.some(a => a.type !== 'focus_change' && !PASSIVE.includes(a.type))) continue;
      const df = sumOf(between, 'focus_change');
      if (df !== 0) { over = (Math.abs(fo[i].thon.defocus_m) - Math.abs(fo[i - 1].thon.defocus_m)) / df > 0.3; break; }
    }
    const want = over ? -(d + 1e-6) : -(1e-6 - d);
    return { action: act('focus_change', Number(clamp(want, -4.9e-6, 4.9e-6).toPrecision(3))), why: `defocus ${round(d * 1e6, 2)} um: to about 1 um underfocus${over ? ' (over focus now: through focus)' : ''}` };
  }
  const stig = (target, stage) => {
    if (thonGood(t, target, c.fit)) return null;
    if (t.astigmatism_m < target) return { action: act('falcon_measure'), why: `${stage}: astigmatism is below ${target} m but the fit error ${t.astigmatism_fit_error} is not below ${c.fit}: measure again` };
    const mv = correctorMove(s, STIG, thonErr(st.T), thonErr, () => true, 0.005);
    return { ...mv, why: `${stage}: astigmatism ${Number(t.astigmatism_m.toPrecision(3))} m, to below ${target} m: ${mv.why}` };
  };
  if (st.aperture === 'inserted') return stig(c.astig, 'step 3, aperture in') || { action: 'done', why: `astigmatism below ${c.astig} m with fit error below ${c.fit}, aperture in` };
  if (!st.stage1) { const n = stig(c.astig, 'step 1'); if (n) return n; }
  if (!st.comaOk) return comaStep();
  if (!st.stage2) { const n = stig(c.astig / 2, 'step 2, after coma-free'); if (n) return n; }
  return { action: act(c.insert), why: 'step 3: the objective aperture in, then stigmate again' };
}

// ---- facts for the model, every turn ----------------------------------------------------------------
function facts(s, cur) {
  const c = s.spec.done_check;
  const beam = cur.beam
    ? { diameter_pct_of_width: round(cur.diam, 1), centre_off_pct_of_width: round(cur.offPct, 2), centre_off_px: { dx: round(cur.off.x), dy: round(cur.off.y) }, ...(cur.ratio ? { long_short_axis_ratio: round(cur.ratio, 3), axis_angle_deg: cur.ang === null ? null : round(cur.ang) } : {}) }
    : 'no beam measured on this frame';
  const out = { intensity_sum_now: round(cur.int, 4), beam };
  const mapped = ['centred_whole', 'spread_centred', 'gun_tilt_edges', 'gun_shift_stable'].includes(c.kind);
  if (cur.max !== null && !mapped) out.camera_max = cur.max;  // (in these skills the camera saturates on any small beam)
  if (cur.beam) { out.beam.whole_beam_on_picture = cur.whole; out.beam.diameter_fov = round(cur.d, 3); out.beam.offset_fov = { x: round(cur.off.x / cur.w, 3), y: round(cur.off.y / cur.h, 3) }; }
  if (mapped) {
    out.beam_map = s.map ? { crossover: s.map.xo, slope_below_per_unit: round(s.map.kb, 2), slope_above_per_unit: round(s.map.ka, 2), intensity_for_0_3: s.map.it, shift_matrix: s.map.M ? 'read' : 'not sent', side_now: cur.I !== null ? (cur.I < s.map.xo ? 'below' : 'above') : (s._side || 'above (assumed: TemControl set the map intensity)') } : 'no BEAM MAP: moves worked out from two measured diameters';
    if (s._check) out.last_move_check = s._check;
    out.stable = cur.stable;
  }
  if (c.kind === 'gun_tilt_edges') {
    const st = edgeState(s);
    const r6 = v => (v === null || v === undefined ? null : round(v, 6));
    const res = r => (r ? { edge_minus: r6(r.minus), edge_plus: r6(r.plus), middle: r6(r.mid), misalignment_um: round(r.um, 1) } : 'not yet');
    out.screen_current_na = cur.cur;
    out.gun_tilt_from_start = { dx: r6(cur.tilt.x), dy: r6(cur.tilt.y) };
    out.scan = { pass: st.pass ? st.pass.n : 1, axis: st.pass ? st.pass.axis : 'x', x: res(st.pass && st.pass.res.x), last_pass: st.last ? { x: res(st.last.res.x), y: res(st.last.res.y) } : 'none yet' };
    out.next = edgeNext(s, cur);
    out.done_needs = `a pass (x, then y) whose misalignment is below ${c.um} um in x and in y (${c.mPer} m a unit of gun tilt), each edge found between two points ${c.res} apart, and the tilt within ${c.um} um of both middles`;
  } else if (c.kind === 'fine_alignment') {
    const st = fineState(s);
    const pick = (o, keys) => (o ? Object.fromEntries(keys.filter(k => o[k] !== undefined).map(k => [k, o[k]])) : null);
    out.aperture = st.aperture;
    out.thon_latest = st.T ? { ...pick(st.T.thon, ['ok', 'defocus_m', 'astigmatism_m', 'astigmatism_angle_deg', 'astigmatism_fit_error', 'sectors_used', 'rings_to_A', 'error']), measured_since_last_change: st.Tfresh } : 'not measured yet';
    out.coma_latest = st.C ? { ...pick(st.C.coma, ['ok', 'defocus_diff_x_m', 'defocus_diff_y_m']), measured_since_last_change: st.Cfresh } : 'not measured yet';
    out.steps_done = { stigmated_aperture_out: st.stage1, coma_free: st.comaOk, stigmated_after_coma_free: st.stage2 };
    out.stigmator_from_start = netOf(s.applied || [], 'stigmator_change');
    out.coma_free_from_start = netOf(s.applied || [], 'coma_free_change');
    out.next = fineNext(s);
    out.done_needs = `the whole sequence: a coma_measure with both differences below ${c.coma} m and no coma-free move after it, the objective aperture inserted, and the latest falcon_measure, with nothing changed since, showing a Thon fit, astigmatism below ${c.astig} m and fit error below ${c.fit}`;
  } else if (c.kind === 'aperture_centred') {
    const st = apState(s);
    out.projector_mode_now = cur.mode || 'not changed in this session';
    out.aperture = cur.inserted ? 'inserted' : 'retracted (or not inserted in this session)';
    out.beam_is = 'the central beam (bright spot), not the aperture shadow';
    const e = shadowErr(cur);
    if (e) out.shadow_centre_minus_central_beam_px = { x: round(e.x, 1), y: round(e.y, 1), pct_of_width: round(100 * Math.hypot(e.x, e.y) / cur.w, 2) };
    out.shadow_measured_now = !!cur.shadow;
    out.centred_since_last_aperture_move = st.centred;
    out.next = apNext(s, cur, s._t);
    out.done_needs = `the aperture shadow measured centred on the central beam within ${c.percent} % of the width since the last aperture move, then ${c.retract} and projector_mode Imaging last`;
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
  if (c.kind === 'gun_tilt_edges') {
    const st = edgeState(s);
    if (st.done) return null;
    if (!st.last) return `not done yet: no pass finished (both edges in x, the tilt at their middle, then both edges in y, the tilt at their middle; each edge between two points ${c.res} apart).`;
    const r = st.last.res;
    if (r.x.um > c.um || r.y.um > c.um) return `not done yet: the last pass measured a misalignment of ${round(r.x.um, 1)} um in x and ${round(r.y.um, 1)} um in y (at most ${c.um}): another pass.`;
    return `not done yet: the gun tilt must be within ${c.um} um of the middles (x ${round(r.x.mid, 6)}, y ${round(r.y.mid, 6)} from the start).`;
  }
  if (c.kind === 'fine_alignment') {
    const st = fineState(s);
    const applied = s.applied || [];
    const restored = lastIndex(applied, 'alignments_restore');
    if (!st.comaOk) return `not done yet: no coma_measure${restored >= 0 ? ' since the last alignments_restore' : ''} with both defocus differences below ${c.coma} m and no coma-free move after it.`;
    if (st.aperture !== 'inserted' || lastIndex(applied, c.insert) < restored) return `not done yet: the objective aperture must be inserted${restored >= 0 ? ' (since the last alignments_restore)' : ''}.`;
    if (!st.T) return 'not done yet: no falcon_measure result (measurements.thon) in this session.';
    if (!st.Tfresh) return 'not done yet: something changed since the last falcon_measure: measure again.';
    if (!thonGood(st.T.thon, c.astig, c.fit)) return `not done yet: the last falcon_measure must show astigmatism below ${c.astig} m with fit error below ${c.fit} (it shows ${st.T.thon.astigmatism_m} m, fit error ${st.T.thon.astigmatism_fit_error}${st.T.thon.ok === false ? ', fit not ok' : ''}).`;
    return null;
  }
  if (c.kind === 'aperture_centred') {
    const st = apState(s);
    const applied = s.applied || [];
    if (!st.centred) return `not done yet: the aperture shadow must be measured centred on the central beam within ${c.percent} % of the width since the last aperture move (${st.pct === null ? 'not measured' : `${round(st.pct, 2)} %`}).`;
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
    if (c.size && Math.abs(cur.d - c.size) > c.sizeTol) return `not done yet: the beam is ${round(cur.d, 3)} of the field across (${c.size} +- ${c.sizeTol} needed).`;
    if (!cur.stable) return 'not done yet: the measurement is not stable (TemControl\'s stable: false).';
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
    const um = c2Um(s, st);
    if (c.um && um === null) return `not done yet: the aperture's effect is not measured yet (two trial aperture moves at the spread beam), so its error in um is not known (at most ${c.um} um).`;
    if (um !== null && um > c.um) return `not done yet: worked out from the aperture's measured effect, the aperture is still ${round(um, 2)} um off (at most ${c.um} um).`;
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
    if (e === null || e > SAFE_DIFFRACTION_EXPOSURE_MS) return `projector_mode Diffraction only with the exposure at ${SAFE_DIFFRACTION_EXPOSURE_MS} ms or less (it is ${e === null ? 'not known: TemControl sends no exposure_ms' : `${e} ms`}): the central beam is very bright.`;
  }
  if (type === 'exposure' && projectorMode(applied) === 'Diffraction' && dx > SAFE_DIFFRACTION_EXPOSURE_MS) {
    return `exposure ${dx} ms in diffraction: at most ${SAFE_DIFFRACTION_EXPOSURE_MS} ms while the projector is in Diffraction.`;
  }
  const tem = TEM_ACTIONS[type];
  if (tem && tem.net) {
    const n = netOf(applied, type);
    if (Math.abs(n.x + dx) > tem.net + 1e-12 || Math.abs(n.y + dy) > tem.net + 1e-12) return `${type} would take it more than ${tem.net} from the start (now ${round(n.x, 6)}, ${round(n.y, 6)}); ${tem.restore || 'gun_restore'} goes back to the start.`;
  }
  const c = s.spec.done_check;
  if (c && c.kind === 'gun_shift_stable' && SHIFTS.includes(type) && spotNow(s, t) === c.test) return `${type} is not used at spot size ${c.test}: centre with gun_shift_change here, or go back to spot ${c.ref}.`;
  if (c && c.kind === 'round_through_focus' && type === c.corrector && c.field && field !== c.field) return `${type} only with field ${c.field} in this skill.`;
  // the intensity in steps (TemControl refuses more than 1.5 x its max_intensity_step too)
  if (['intensity_change', 'intensity_set'].includes(type) && (s.spec.actions || []).includes('intensity_change')) {
    const obs = s.obs || [];
    const cur = obs[obs.length - 1];
    const st = cur ? stepCap(s, cur) : null;
    const move = type === 'intensity_change' ? Math.abs(dx) : (cur && cur.I !== null && cur.I !== undefined ? Math.abs(dx - cur.I) : null);
    if (st && move !== null && move > 1.5 * st.cap) return `${type} ${dx} is too big a step here: at most ${p3(st.cap)} (${st.from}); the beam size changes fast at this magnification and one jump loses it. Step with intensity_change, keeping the beam on the picture.`;
  }
  if (type === 'intensity_set' && c && ['centred_whole', 'spread_centred', 'gun_tilt_edges', 'gun_shift_stable'].includes(c.kind)) {
    // an absolute jump only to the BEAM MAP's intensity for 0.3 of the field
    if (!s.map || s.map.it === null || s.map.it === undefined) return 'intensity_set only to the BEAM MAP\'s intensity for 0.3 of the field, and no BEAM MAP was sent: use intensity_change.';
    if (Math.abs(dx - s.map.it) > 0.002) return `intensity_set only to the BEAM MAP's intensity for 0.3 of the field (${s.map.it}).`;
  }
  if (c && c.kind === 'gun_tilt_edges' && type === 'gun_tilt_change') {
    // MiCo's scan: every point is fixed by the measurements (coarse, bisection, middle); any other tilt spoils it
    const obs = s.obs || [];
    const cur = obs[obs.length - 1];
    const plan = cur ? edgeNext(s, cur) : null;
    const pa = plan && plan.action && typeof plan.action === 'object' ? plan.action : null;
    if (!pa) return `no gun tilt move now: ${plan ? (plan.action === 'done' ? 'done' : plan.why) : 'nothing measured yet'}.`;
    if (pa.type !== 'gun_tilt_change') return `not now: the next action is ${pa.type} dx ${pa.dx}, dy ${pa.dy} (${plan.why}).`;
    if (Math.abs(dx - pa.dx) > 1e-6 || Math.abs(dy - pa.dy) > 1e-6) return `the scan's next point is fixed: gun_tilt_change dx ${pa.dx}, dy ${pa.dy} (${plan.why}); make exactly that.`;
  }
  return null;
}

module.exports = { parse, handles, observe, notDone, stepRefused, KINDS, SAFE_DIFFRACTION_EXPOSURE_MS, _c2State: c2State, _stigState: stigState };
