---
name: trackball-calibration
description: Live camera skill for TemControl. The AI finds the beam on the Flucam picture by itself (opening valves, unblanking, inserting the screen, retracting the beam stopper, exposure, intensity, spot size, magnification), centres it and makes at least two measured beam-shift moves to calibrate the trackball at the given magnification.
live: true
values: model
actions: temcontrol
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
   - nothing anywhere: step the intensity both ways (in steps, below), then go one magnification down to find it, centre it there, and come back up.
3. With the beam placed, move it with beam_shift at least twice, in directions 30 degrees or more apart (for example 60 px right, then back, then 60 px up, then back). TemControl measures how far it really moved.
4. Answer done when the beam is centred and at least two moves are measured.

Intensity in steps, never one jump (measured on a Tundra, Micro spot 4, 290,000-590,000x): the change of beam size
per unit of intensity grows with magnification (about 40 fields a unit at 13,000x, 700-1,600 at 370,000-590,000x), so
a jump to a predicted intensity loses the beam. Each intensity move is at most 0.1 of the field over the slope of the
side the beam is on: TemControl sends it as beam_map.max_intensity_step and refuses more than 1.5 x it; the module
splits its own moves. After each step, more than 0.15 of the field off centre: beam shift back first. A beam that slides sideways as the intensity changes means a misaligned
condenser: say so in the answer (beam shift will not fix it). No edge near 1.0 of the field is not lost (the beam
fills the picture): step back to where it was last seen. At high magnification the beam is never under about 0.25 of
the field at crossover. After a bright beam the screen glows for about 10 s: a faint disc whose camera_max falls (46
to 3) is afterglow; wait for it to fade before trusting it.
Magnification: change it at the intensity already set, then walk the intensity. Reach it from the magnification
below (coming from above left the beam 0.7 of the field elsewhere: lens hysteresis), starting from the beam shift
centred there in this run; after a condenser alignment old centred shifts no longer hold.
Each turn's text gives the readings now (exposure, camera max of 4095, intensity, spot size, defocus, column valves, screen, blanker, beam stopper) and whether your last action was applied or refused, with the reason.

Actions (field type; numbers in dx, dy):
- beam_shift: px of this frame, the move that brings the beam centre to the frame centre (measured)
- beam_shift_m: relative, metres, at most 2e-6
- beam_shift_set: absolute, metres
- exposure: dx ms, 0.1 to 400
- intensity_change: dx, at most 0.02 either way, and never over max_intensity_step (below)
- intensity_set: dx absolute
- spot_size_step: dx -3..3
- spot_size_set: dx index
- focus_change: dx metres
- magnification_step: dx steps
- stigmator_change: field stigmator Condenser|Objective|Diffraction; dx, dy at most 0.05
- stage_move: dx, dy metres, at most 2e-5
- no numbers: open_column_valves, close_column_valves, blank_beam, unblank_beam, insert_screen, retract_screen, insert_beam_stopper, retract_beam_stopper, normalize_all
