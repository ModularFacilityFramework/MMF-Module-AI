---
name: beam-centre
description: Live camera skill. Centres the electron beam spot on the viewing screen's centre with beam shift, one step per frame, from the instrument's own spot measurements; stops when the spot is within the done distance, or when the spot is not seen properly.
live: true
actions: beam_shift, none, stop
moves: beam_shift=centroid
target: screen_centre
image: 1024 jpeg 90
measurements: centroid, radius, peak, saturated, screen_centre, calibration_id
limits: max_step_px=200, max_steps=20, max_total_px=800, done_px=8
deadline_s: 5
thinking: plan_and_check
min_confidence: 0.5
reply_form: regex
---
# Centre the beam spot (beam shift)

The frame is the viewing screen (fluorescent screen camera), greyscale. The instrument measures the spot: `centroid`
(x, y in pixels of the frame), `radius` (pixels), `peak` (raw counts) and `saturated` (true when the peak is at the
camera's maximum). `screen_centre` is the target (fractions of the picture, or pixels). The offset to move is given
as `offsets_px.beam_shift`.

## Each step
1. Check the picture against the numbers:
   - one compact bright spot, whole on the screen, roughly round: the centroid can be trusted;
   - the spot cut by the edge of the screen or picture: the centroid is biased toward the inside. Move with a gain of
     0.5 at most, so the next frame shows more of it;
   - two spots, a ring, streaks, or no spot: action "none", stop_reason "not_visible", and say what you see;
   - saturated: the centroid is still usable; say so in the observation and advise less intensity if the spot is
     flat-topped and large.
2. If the distance of `offsets_px.beam_shift` is at most `limits.done_px`: done (action "none", done true).
3. Otherwise action "beam_shift" with a gain:
   - 0.8 for a clean, whole spot far from the target;
   - 0.6 when the last step overshot or missed (see `last_action` and the previous turns);
   - 0.5 when the spot is cut by an edge, or the confidence is low.
4. If the last two steps moved the spot the wrong way (the distance grew both times), action "stop" and advise the
   operator to check the beam-shift calibration for this magnification.

## Planning and the final check (thinking turns)
- At the start: say what the frame shows and whether centring with beam shift is the right step (a spot far off the
  screen may need the operator first).
- At the end: confirm the spot is centred, round and whole, and give one sentence for the operator's log.

## Never
- Never give a step larger than the instrument's limit; the system clamps it, but aim smaller.
- Never change anything other than the beam shift.
