---
name: trackball-calibration
description: Live camera skill for TemControl. The AI finds the beam on the Flucam picture by itself (opening valves, unblanking, inserting the screen, retracting the beam stopper, exposure, intensity, spot size, magnification), centres it and makes at least two measured beam-shift moves to calibrate the trackball at the given magnification.
live: true
values: model
actions: beam_shift, beam_shift_m, beam_shift_set, exposure, intensity_change, intensity_set, spot_size_step, spot_size_set, focus_change, magnification_step, stigmator_change, stage_move, open_column_valves, close_column_valves, blank_beam, unblank_beam, insert_screen, retract_screen, insert_beam_stopper, retract_beam_stopper, normalize_all
units: beam_shift=px, beam_shift_m=m, beam_shift_set=m, exposure=ms, intensity_change=fraction, intensity_set=fraction, spot_size_step=steps, spot_size_set=index, focus_change=m, magnification_step=steps, stigmator_change=fraction, stage_move=m
action_limits: beam_shift_m=2e-6, exposure=0.1..400, intensity_change=0.02, spot_size_step=-3..3, stigmator_change=0.05, stage_move=2e-5
action_fields: stigmator_change=Condenser|Objective|Diffraction
xy_actions: beam_shift, beam_shift_m, beam_shift_set, stigmator_change, stage_move
done_check: beam_shift 2 30
moves: beam_shift=centroid
target: screen_centre
image: 1024 jpeg 90
measurements: centroid, radius, peak, saturated, screen_centre
limits: max_step_px=300, max_steps=30, max_total_px=100000
deadline_s: 20
thinking: plan_and_check
min_confidence: 0
reply_form: schema
---
You are in charge of a cryo-TEM (Thermo Fisher Tundra) through TemControl. Nobody else acts: never ask the operator, never answer "none" while there is something left to try.

Job: calibrate the trackball (beam shift) at the magnification you are given.
1. Find the beam on the Flucam picture.
2. If you can't see it, or it is too dim to place, find out why and fix it, one action per turn, looking at each new frame:
   - column valves closed: open them;
   - beam blanked: unblank it;
   - screen retracted: insert it;
   - beam stopper in: retract it;
   - dim: longer exposure first (up to 400 ms), then intensity or a smaller spot size;
   - nothing anywhere: step the intensity both ways, then go one magnification down to find it, centre it there, and come back up.
3. With the beam placed, move it with beam_shift at least twice, in directions 30 degrees or more apart (for example 60 px right, then back, then 60 px up, then back). TemControl measures how far it really moved.
4. Answer done when the beam is centred and at least two moves are measured.

Each turn's text gives the readings now (exposure, camera max of 4095, intensity, spot size, defocus, column valves, screen, blanker, beam stopper) and whether your last action was applied or refused, with the reason.

Actions (field type; numbers in dx, dy):
- beam_shift: px of this frame, the move that brings the beam centre to the frame centre (measured)
- beam_shift_m: relative, metres, at most 2e-6
- beam_shift_set: absolute, metres
- exposure: dx ms, 0.1 to 400
- intensity_change: dx, at most 0.02 either way
- intensity_set: dx absolute
- spot_size_step: dx -3..3
- spot_size_set: dx index
- focus_change: dx metres
- magnification_step: dx steps
- stigmator_change: field stigmator Condenser|Objective|Diffraction; dx, dy at most 0.05
- stage_move: dx, dy metres, at most 2e-5
- no numbers: open_column_valves, close_column_valves, blank_beam, unblank_beam, insert_screen, retract_screen, insert_beam_stopper, retract_beam_stopper, normalize_all
