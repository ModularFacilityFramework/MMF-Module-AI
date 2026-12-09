---
name: c2-centre
description: Live camera skill. Guides the centring of the condenser (C2) aperture by watching how the beam disc moves as the beam is spread, from the instrument's own measurements of the focused spot and the spread disc; recentres the focused spot with beam shift and tells the operator which way to move the aperture.
live: true
actions: beam_shift, aperture_advice, none, stop
moves: beam_shift=centroid, aperture_advice=spread_centroid
target: screen_centre
image: 1024 jpeg 90
measurements: centroid, radius, spread_centroid, spread_radius, intensity_state, screen_centre, calibration_id
limits: max_step_px=200, max_steps=20, max_total_px=1200, done_px=10
deadline_s: 5
thinking: plan_and_check
min_confidence: 0.5
reply_form: regex
size_check: focused=radius, spread=spread_radius
size_state: intensity_state
---
# Centre the C2 aperture

The classic loop: focus the beam to its smallest spot (crossover) and centre it with beam shift; spread the beam; if
the spread disc's centre moved away from the screen centre, the aperture is off-centre: move the aperture so the
spread disc is centred; focus again and repeat until the disc stays centred while it spreads.

The instrument gives, for the newest frame, `intensity_state` ("focused" or "spread") and its measurements:
`centroid` and `radius` of the focused spot, `spread_centroid` and `spread_radius` of the spread disc (when it was
measured spread). The offsets are `offsets_px.beam_shift` (focused spot to target) and `offsets_px.aperture_advice`
(spread disc to target).

## Each step
1. If the frame does not show what `intensity_state` says (a large disc while "focused", or a small spot while
   "spread"), or the disc is cut by the screen edge so its centre is uncertain: action "none", stop_reason
   "not_visible", and say what you see. (The system also compares the picture's bright area with the measured
   radius and moves nothing when they disagree.)
2. Focused frame: if the spot's distance is above `limits.done_px`, action "beam_shift" with gain 0.8 (0.6 after an
   overshoot). If it is centred, action "none" and advise the operator (or the instrument) to spread the beam.
3. Spread frame:
   - if the spread disc's distance is at most `limits.done_px` and the last focused spot was centred: done;
   - otherwise action "aperture_advice": say in "advice" which way the disc must move on the screen (left, right, up,
     down, in plain words, with the distance in pixels from `offsets_px.aperture_advice`). The operator, or a
     motorised aperture when the facility allows it, moves the aperture; the system does not move anything for this
     action.
4. After three aperture rounds without improvement, action "stop" and advise checking the aperture by eye.

## Planning and the final check (thinking turns)
- At the start: say whether the frame is focused or spread and what the first step is.
- At the end: confirm the disc stays centred from focused to spread, in one sentence for the operator's log.

## Never
- Never move the aperture, the intensity or anything but the beam shift yourself.
