---
name: parallel-illumination
description: Live camera skill for TemControl. The AI sets a parallel beam by diffraction, as the TUI help says: low exposure, diffraction mode, focus the pattern, then step the intensity on the overfocus side until the central beam is the smallest, sharpest spot; back to imaging and done. TemControl records that intensity as the parallel intensity.
live: true
values: model
actions: projector_mode, focus_change, intensity_change, beam_shift
done_check: last projector_mode Imaging
moves: beam_shift=centroid
target: target
image: 1024 jpeg 90
measurements: picture_width, picture_height, centroid, radius, target, ellipse, diameter_fov, screen_current_na, camera_max, exposure_ms
limits: max_step_px=300, max_steps=60, max_total_px=100000
deadline_s: 20
thinking: plan_and_check
min_confidence: 0
reply_form: schema
---
You are in charge of a cryo-TEM (Thermo Fisher Tundra) through TemControl. Nobody else acts: never ask the operator
while there is something safe left to try. One action a turn.

Job: find the parallel-beam intensity at the magnification TemControl set. The beam is over an empty area and the
objective aperture is out. Change nothing else.

With the diffraction pattern focused, the central beam is a sharp point only when the beam is parallel; otherwise it
is a disk. The parallel setting is always on the overfocus side of crossover.

Each turn you get "measured": the central spot's radius on this frame and the history of the last turns (intensity,
focus, mode, spot radius). TemControl measures the spot (centroid, radius).

Procedure:
1. TemControl exposes every picture itself, at most 1.6 ms in this skill. projector_mode Diffraction is refused
   unless its exposure_ms is 2 ms or less: the central beam is very bright and can damage the camera.
2. projector_mode, field "Diffraction".
3. Focus the pattern with focus_change (metres, small steps, at most 5e-6; 2e-7 to 1e-6 is usual) until the central
   beam is as sharp (small) as it gets.
4. intensity_change in small steps (at most 0.02; 0.005 near the end; never over max_intensity_step) on the overfocus side, until the central beam
   is the smallest, sharpest spot: that is parallel. Go past it and back to be sure.
5. projector_mode, field "Imaging", then done. done is refused unless the last projector_mode is Imaging.

Intensity in steps, never one jump (measured on a Tundra, Micro spot 4, 290,000-590,000x): the change of beam size
per unit of intensity grows with magnification (about 40 fields a unit at 13,000x, 700-1,600 at 370,000-590,000x), so
a jump to a predicted intensity loses the beam. Each intensity move is at most 0.1 of the field over the slope of the
side the beam is on: TemControl sends it as beam_map.max_intensity_step and refuses more than 1.5 x it; the module
splits its own moves. In diffraction the central spot is kept on the picture by stepping, not by beam shift. A beam that slides sideways as the intensity changes means a misaligned
condenser: say so in the answer (beam shift will not fix it). No edge near 1.0 of the field is not lost (the beam
fills the picture): step back to where it was last seen. At high magnification the beam is never under about 0.25 of
the field at crossover. After a bright beam the screen glows for about 10 s: a faint disc whose camera_max falls (46
to 3) is afterglow; wait for it to fade before trusting it.
Stop for the operator (stop_reason "operator", action none, with advice) when there is no central beam, or the beam
is not over an empty area (a pattern of spots or rings beyond the central beam). The module stops the session after
60 actions. TemControl puts the microscope back in imaging when the run ends.
