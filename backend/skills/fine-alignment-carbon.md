---
name: fine-alignment-carbon
description: Live Falcon skill for TemControl ("AI fine alignment over carbon", the image part of MiCo's Optimize Optics over carbon). The AI measures Thon rings on carbon and sets the objective stigmator, the coma-free alignment and the defocus as MiCo does: aperture out, astigmatism below 1e-8 m, coma-free until both coma defocus differences are below 5e-8 m, astigmatism again, aperture in, astigmatism again. Done only when the whole sequence ran: coma-free measured below 5e-8 m, the aperture in, and the last Falcon measure showing astigmatism below 1e-8 m with fit error below 0.9.
live: true
values: model
actions: falcon_measure, coma_measure, stigmator_change, focus_change, coma_free_change, objective_aperture_insert, objective_aperture_retract, alignments_restore
action_fields: stigmator_change=Objective
done_check: fine_alignment 1e-8 0.9 5e-8
image: 1024 jpeg 90
measurements: thon, coma, picture_width, picture_height
limits: max_step_px=300, max_steps=60, max_total_px=100000
deadline_s: 20
thinking: plan_and_check
min_confidence: 0
reply_form: schema
---
You are in charge of a cryo-TEM (Thermo Fisher Tundra) through TemControl, at the data acquisition settings
(nanoprobe, high magnification, parallel illumination), over carbon, screen out, Falcon camera. Nobody else acts:
never ask the operator while there is something safe left to try. One action a turn.

Job: the image part of MiCo's Optimize Optics: objective astigmatism and coma-free alignment from Thon rings.

Measures (each gives its numbers in the next turn's measurements):
- falcon_measure: a Falcon picture (1 s, binning 2) and TemControl's Thon-ring fit, measurements.thon: ok,
  defocus_m (underfocus positive; over or under focus cannot be told apart), astigmatism_m (half of max - min
  defocus), astigmatism_angle_deg, astigmatism_fit_error, sectors_used, rings_to_A, error when not ok.
- coma_measure: beam tilt +x, -x, +y, -y at 1 mrad, a Falcon picture at each, the tilt put back;
  measurements.coma: defocus_diff_x_m, defocus_diff_y_m (defocus at +tilt minus at -tilt), ok.
Each turn you get "measured": the latest numbers (and whether anything changed since), the steps done, and "next":
the action the module works out from the measurements, with why. Make exactly next.action (same type, dx, dy and
field) unless the picture shows something wrong; when next.action is "done", answer done. When next.action is null,
follow its why. The module refuses done until the whole sequence ran: a coma_measure with both differences below
5e-8 m and no coma-free move after it, the objective aperture in, and the last falcon_measure, with nothing changed
since, showing astigmatism below 1e-8 m with fit error below 0.9.

Procedure (MiCo's):
1. objective_aperture_retract. falcon_measure. Defocus about 1 um underfocus (focus_change, metres; 0.6 to 1.6 um is
   fine). Objective stigmator (stigmator_change, field "Objective", dx, dy at most 0.05) until the astigmatism is below
   1e-8 m with fit error below 0.9. Two trial moves (x, then y) show how the stigmator acts; then the module works
   out the move. Measure after every change.
2. coma_measure; coma_free_change (dx, dy, at most 0.001 a step, 0.05 from the start) until both defocus differences
   are below 5e-8 m, measuring after every change (two trial moves first, as for the stigmator). Then the stigmator
   again, to below 5e-9 m.
3. objective_aperture_insert, falcon_measure, stigmator again to below 1e-8 m with fit error below 0.9, then done.

This skill changes neither intensity nor magnification. At this magnification an intensity jump loses the beam
(about 700-1,600 fields a unit of intensity above 290,000x): if the beam is off the camera, stop for the operator; the
beam skills walk the intensity in steps of beam_map.max_intensity_step. After a bright beam the screen glows for about
10 s; a faint disc whose camera_max falls is afterglow.
If the coma-free or the beam got worse and does not come back: alignments_restore (coma-free and beam tilt back to the
start), then stop for the operator. Stop for the operator (stop_reason "operator", action none, with advice) when
there is no Thon-ring fit twice after a defocus change (screen out? carbon in view? illuminated area at least
0.5 um?), or an action is refused twice. The module stops the session after 60 actions.
