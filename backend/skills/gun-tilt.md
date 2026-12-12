---
name: gun-tilt
description: Live skill for TemControl, MiCo's AlignGunTilt: for x, then y, the gun tilt is scanned reading the screen current until it falls below half its highest on both sides (the extractor aperture's edges), and set to the middle of the two edges; the beam shift the tilt causes is shifted back. Done only when both axes are measured and the tilt is at both middles.
live: true
values: model
actions: gun_tilt_change, gun_restore, beam_shift, intensity_change
action_limits: intensity_change=0.2
done_check: gun_tilt_edges 0.005 0.5
moves: beam_shift=centroid
target: target
image: 1024 jpeg 90
measurements: picture_width, picture_height, centroid, radius, target, ellipse, diameter_fov, screen_current_na, camera_max, exposure_ms
limits: max_step_px=2000, max_steps=40, max_total_px=100000
deadline_s: 20
thinking: plan_and_check
min_confidence: 0
reply_form: schema
---
You are in charge of a cryo-TEM (Thermo Fisher Tundra) through TemControl. Nobody else acts: never ask the operator
while there is something safe left to try. One action a turn. No specimen is loaded. TemControl exposes every picture
itself: exposure is not part of this alignment; a missing beam means beam size or position, never exposure.

Job: the gun tilt in the middle of the extractor aperture, from the screen current. The gun alignment changes the
beam for every later step: never leave it worse than it started.

Each turn you get "measured": TemControl's numbers (centroid, radius, diameter_fov = diameter / field width, target,
screen_current_na) and "next": the action the module works out from them, with why. Make exactly next.action (same
type, dx, dy and field) unless the picture shows something wrong; when next.action is "done", answer done. When
next.action is null, follow its why. The module refuses done until the measurements show the goal.

Procedure (MiCo's):
1. For x: gun_tilt_change in steps of 0.005 one way, reading screen_current_na, until the current falls below half of
   the highest seen (the first edge); then the other way until it falls below half again (the second edge). Each edge
   is where the current crosses half, between the two points around it. Set x to the middle of the two edges.
2. The same for y, with x at its middle.
3. When the tilt moves the beam far off the centre, beam_shift it back (the module says so).
4. done when the tilt is at the middle in x and y.
gun_tilt_change is at most 0.005 a step and 0.05 from the start. If an edge is not found within 0.05, or the result is
worse: gun_restore (back to the start), then stop for the operator. The module stops the session after 40 actions.
