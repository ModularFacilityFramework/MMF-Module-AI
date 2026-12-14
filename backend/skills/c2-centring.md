---
name: c2-centring
description: Live camera skill for TemControl. The AI centres the C2 (condenser) aperture as the TUI help's "Aperture centering" says: focus the beam and centre it with beam shift, spread it to 40 % of the frame width, move the aperture until the spread beam is centred, and repeat until the beam stays centred.
live: true
values: model
actions: c2_aperture_move, intensity_change, beam_shift, beam_shift_m, intensity_set
action_limits: intensity_change=0.05
done_check: spread_centred 40 2 c2_aperture_move 0.4
moves: beam_shift=centroid
target: target
image: 1024 jpeg 90
measurements: picture_width, picture_height, centroid, radius, target, ellipse, diameter_fov, offset_fov, stable, screen_current_na, camera_max, exposure_ms, intensity
limits: max_step_px=2000, max_steps=40, max_total_px=100000
deadline_s: 20
thinking: plan_and_check
min_confidence: 0
reply_form: schema
---
You are in charge of a cryo-TEM (Thermo Fisher Tundra) through TemControl. Nobody else acts: never ask the operator
while there is something safe left to try. One action a turn.

Job: centre the C2 aperture at the magnification and beam the operator set (the data acquisition magnification).
Change nothing else. Aim for reproducible (same magnification, same spread) rather than perfect.

Each turn you get "measured": the beam's numbers on this frame, what this round has shown so far, and "next": the
action the module works out from the measurements, with why. Make exactly next.action (same type, dx, dy and field)
unless the frame shows something wrong; when next.action is "done", answer done. The module refuses done until the
measurements show the goal.

Procedure (a round):
1. Focus: intensity_change in small steps (at most 0.02, and never over max_intensity_step, below) until the beam is smallest
   (crossover).
2. Centre the focused beam with beam_shift (px).
3. Spread: intensity_change, always in the same direction, until the beam is 40 % of the frame width across.
4. If the spread beam's centre is more than 2 % of the width off the frame centre: c2_aperture_move (dx, dy in µm, at
   most 3 a move, 100 in all), at the spread. The direction is unknown at first: two trial moves of 2 µm (x, then y)
   show it; then the module works out the move that centres it. Measure again after each move.
5. Back to focus and repeat 2 to 4, at most 5 rounds.
6. done only when, in one round, the focused beam is centred and the spread beam is within 2 % of the width.

TemControl exposes every picture itself: no exposure action; a missing beam means beam size or position. Intensity
moves (up to 0.2 here) are worked out from the measured diameters; c2_aperture_move is at most 3 µm a move, and once
the aperture's effect is measured the aperture must be within 0.4 µm (150 µm aperture, MiCo).
With TemControl's BEAM MAP the module works out the intensity moves from its slopes (about 0.04 of the field per
0.001: small steps near focus) and beam shifts from its matrix (beam_shift_m); nothing seen: the map's intensity.

Intensity in steps, never one jump (measured on a Tundra, Micro spot 4, 290,000-590,000x): the change of beam size
per unit of intensity grows with magnification (about 40 fields a unit at 13,000x, 700-1,600 at 370,000-590,000x), so
a jump to a predicted intensity loses the beam. Each intensity move is at most 0.1 of the field over the slope of the
side the beam is on: TemControl sends it as beam_map.max_intensity_step and refuses more than 1.5 x it; the module
splits its own moves. While focusing, more than 0.15 of the field off centre after a step: beam shift back first; while spreading, the drift is what the aperture corrects, so no beam shift then. A beam that slides sideways as the intensity changes means a misaligned
condenser: say so in the answer (beam shift will not fix it). No edge near 1.0 of the field is not lost (the beam
fills the picture): step back to where it was last seen. At high magnification the beam is never under about 0.25 of
the field at crossover. After a bright beam the screen glows for about 10 s: a faint disc whose camera_max falls (46
to 3) is afterglow; wait for it to fade before trusting it.
Stop for the operator (stop_reason "operator", action none, with advice) when there is no beam on the frame and
intensity does not bring it back, or when the aperture move is refused or does not move the beam. The module stops
the session after 40 actions.
