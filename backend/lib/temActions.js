// TemControl's action types (Thermo Fisher Tundra), the one list every TemControl live skill uses: "actions:
// temcontrol" in a skill with "values: model" stands for all of them. For each: the unit of its numbers (none: it
// takes no numbers), whether it takes two (xy), the field it needs, whole steps only (integer), and its hard limit.
// The limits are safety rails: a skill may narrow them, never widen them, and TemControl checks its own as well.
// risk: the reply must name the action's risk (a reply without it is refused).
// step: the most one move may be (the length of dx, dy); session: the most all its moves together may be in
// one session (the sum of their lengths); beyond either it is refused with the reason.
// wide: the furthest a skill's action_limits may widen the limit (computed intensity moves in the alignment skills:
// MiCo's FocusBeam needed about 0.1 at 13000x); without action_limits the limit applies.
// net: the most the action's dx and dy may each add up to since the session start or the last `restore` action.
// safe: projector_mode Diffraction is refused unless the exposure is known to be at most exposure_max_ms, and no
// exposure above it is allowed while in Diffraction (lib/liveChecks.js), whatever the skill.
// needs 'vacuum': refused when the turn says the column vacuum is not ready (state or measurements
// column_vacuum_ready: false, or the readings text says the vacuum is not ready), whatever the model thinks.
// What each action does, when to use it, what to check, its risks and how to undo it: the ready-made skill
// tem-control-reference (backend/skills/tem-control-reference.md), given to every session of a TemControl skill.
const TEM_ACTIONS = {
  beam_shift: { unit: 'px', xy: true },                                                  // and max_step_px
  beam_shift_m: { unit: 'm', xy: true, limit: { min: -2e-6, max: 2e-6 }, wide: { min: -1e-5, max: 1e-5 } }, // wide: a skill's action_limits may allow up to 10 um (the full offset off the picture)
  beam_shift_set: { unit: 'm', xy: true, limit: { min: -1e-5, max: 1e-5 } },
  exposure: { unit: 'ms', limit: { min: 0.1, max: 400 } },
  intensity_change: { unit: 'fraction', limit: { min: -0.02, max: 0.02 }, wide: { min: -0.2, max: 0.2 } }, // wide: see below
  intensity_set: { unit: 'fraction', limit: { min: 0, max: 1 } },
  spot_size_step: { unit: 'steps', integer: true, limit: { min: -3, max: 3 } },
  spot_size_set: { unit: 'index', integer: true, limit: { min: 1, max: 11 } },
  focus_change: { unit: 'm', limit: { min: -5e-6, max: 5e-6 } },
  magnification_step: { unit: 'steps', integer: true, limit: { min: -3, max: 3 } },
  stigmator_change: { unit: 'fraction', xy: true, limit: { min: -0.05, max: 0.05 }, fields: ['Condenser', 'Objective', 'Diffraction'] },
  stage_move: { unit: 'm', xy: true, limit: { min: -2e-5, max: 2e-5 }, risk: true },
  c2_aperture_move: { unit: 'um', xy: true, limit: { min: -3, max: 3 }, step: 3, session: 100 },
  gun_tilt_change: { unit: 'fraction', xy: true, limit: { min: -0.005, max: 0.005 }, net: 0.05, restore: 'gun_restore', risk: true },
  gun_shift_change: { unit: 'fraction', xy: true, limit: { min: -0.0001, max: 0.0001 }, net: 0.001, restore: 'gun_restore', risk: true },
  coma_free_change: { unit: 'fraction', xy: true, limit: { min: -0.001, max: 0.001 }, net: 0.05, restore: 'alignments_restore', risk: true }, // Align_BT
  alignments_restore: {},                                                                // coma-free and beam tilt back to the run start
  falcon_measure: {},                                                                    // Falcon 1 s, binning 2: measurements.thon
  coma_measure: {},                                                                      // beam tilt +-x, +-y at 1 mrad: measurements.coma
  gun_restore: {},                                                                       // gun tilt and shift back to the run start
  objective_aperture_insert: {},
  objective_aperture_retract: {},
  objective_aperture_move: { unit: 'um', xy: true, limit: { min: -5, max: 5 }, step: 5, session: 100 },
  projector_mode: { fields: ['Diffraction', 'Imaging'], risk: true, safe: { Diffraction: { exposure_max_ms: 2 } } }, // lib/liveChecks.js
  open_column_valves: { risk: true, needs: 'vacuum' },                                    // refused when the vacuum is not ready
  close_column_valves: { risk: true },
  blank_beam: {},
  unblank_beam: {},
  insert_screen: {},
  retract_screen: { risk: true },
  insert_beam_stopper: {},
  retract_beam_stopper: {},
  normalize_all: { risk: true }
};
// Why the turn says the column vacuum is not ready, or null.
function vacuumNotReady(t) {
  const flag = [t.state && t.state.column_vacuum_ready, t.measurements && t.measurements.column_vacuum_ready].find(v => v !== undefined && v !== null);
  if (flag === false || flag === 'false' || flag === 0) return 'the instrument reports column_vacuum_ready false';
  const m = /vacuum[^\n.;]{0,40}?\b(not ready|not ok|bad|fault|error|interlock)/i.exec(String(t.text || ''));
  return m ? `the readings say "${m[0].trim()}"` : null;
}

module.exports = { TEM_ACTIONS, TEM_ALL: 'temcontrol', REFERENCE_SKILL: 'tem-control-reference', vacuumNotReady };
