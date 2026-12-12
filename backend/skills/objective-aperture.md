---
name: objective-aperture
description: Live camera skill for TemControl. The AI centres the objective aperture as MiCo does: aperture in, diffraction with a short exposure, the aperture shadow centred on the central beam to 1 % of the picture width (focus to sharpen its edge), aperture out, back to imaging; done only when the aperture is retracted and the projector is in Imaging.
live: true
values: model
actions: objective_aperture_insert, objective_aperture_retract, objective_aperture_move, projector_mode, focus_change, magnification_step, exposure
done_check: aperture_centred 1 objective_aperture_move
target: target
image: 1024 jpeg 90
measurements: picture_width, picture_height, centroid, radius, target, aperture_shadow, camera_max
limits: max_step_px=400, max_steps=30, max_total_px=100000
deadline_s: 20
thinking: plan_and_check
min_confidence: 0
reply_form: schema
---
You are in charge of a cryo-TEM (Thermo Fisher Tundra) through TemControl. Nobody else acts: never ask the operator
while there is something safe left to try. One action a turn. No specimen is loaded.

Job: centre the objective aperture on the central beam, then take it out again.

TemControl measures on each frame (px of its live picture) the picture centre (target), camera_max and, only when the
shadow is sharp and round, the aperture's shadow with the central beam in it (aperture_shadow {x, y, radius, fit_rms,
central_beam {x, y, radius}}); when it is missing, the shadow's edge is not sharp: focus_change sharpens it. Each
turn you get "measured": the projector mode, whether the aperture is in, the shadow centre minus the central beam,
and "next": the action the module works out, with why. Make exactly next.action unless the frame shows something
wrong; when next.action is "done", answer done. When next.action is null, follow its why. The module refuses done
until the shadow was measured centred on the central beam within 1 % of the width (since the last aperture move),
the aperture is out and the projector is in Imaging.

Procedure:
1. exposure at most 2 ms (projector_mode Diffraction is refused before, and no exposure above 2 ms in diffraction:
   the central beam is very bright).
2. objective_aperture_insert.
3. projector_mode, field "Diffraction". magnification_step changes the camera length if the shadow does not fit.
4. The aperture's shadow is the round lit area; the central beam is the bright spot. objective_aperture_move (dx, dy
   in µm, at most 5 a move, 100 in all) until the central beam sits at the shadow's centre, within 1 % of the picture
   width. focus_change (metres, small steps) sharpens the shadow's edge. Which way x and y go is learnt from two
   trial moves of 2 µm (x, then y); the module then works out the move.
5. objective_aperture_retract, then projector_mode "Imaging", then done (refused before both).

Stop for the operator (stop_reason "operator", action none, with advice) when there is no beam on the frame and
exposure and intensity do not bring it back, the aperture refuses, or no shadow is seen with the aperture in. The module stops the session after 30 actions.
TemControl returns the microscope to Imaging at the end anyway.
