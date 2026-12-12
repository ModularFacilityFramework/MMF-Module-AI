# Gun alignment and objective aperture actions

The gun alignment (tilt and shift) changes the beam for every later alignment and every later session. Never leave
it changed when the result is worse than at the start: gun_restore, then tell the operator.

## gun_tilt_change (dx, dy; at most 0.005 a step, 0.05 from the start) (RISK)
- Does: tilts the beam from the gun (MiCo: centres the extractor aperture relative to the C2 aperture). On an X-FEG
  it aligns the beam with C2; on an S-FEG it gives the most intensity. One TUI knob step is 0.0005.
- Use: gun-tilt only, on the screen current (screen_current_na): coarse steps, then bisection to the two edges where
  the current falls to half, then the middle. 1 unit = 0.05196 m of misalignment (0.005 = 260 um); done below 20 um.
  The module fixes every point of the scan; any other tilt move is refused.
- Check first: a screen current above 0.2 nA (below 0.015 nA there is no beam).
- Risk: a dimmer, uneven beam for every later step; large steps can lose the beam.
- Undo: the opposite step, or gun_restore.

## gun_shift_change (dx, dy; at most 0.0001 a step, 0.001 from the start) (RISK)
- Does: shifts the beam from the gun, so the beam stays in the same place at every spot size. One TUI knob step is
  0.00001.
- Use: gun-shift only, at spot size 3, after the beam was centred at spot size 9 with beam_shift.
- Check first: the spot size (beam_shift is for spot 9; the gun shift for spot 3).
- Risk: the beam moves at every spot size; a wrong shift makes later spot changes lose the beam.
- Undo: the opposite step, or gun_restore.

## gun_restore
- Does: puts the gun tilt and the gun shift back where they were at the start of the run.
- Use: when a gun step made things worse, the beam is lost, or before stopping for the operator in a gun step.
- Risk: none beyond losing the run's gun changes.

## objective_aperture_insert / objective_aperture_retract
- Does: puts the objective aperture in the beam path or takes it out.
- Use: objective-aperture centring: in for the centring, out again at the end (the alignments run without it).
- Check first: in diffraction, the exposure at most 2 ms.
- Risk: left in when it should be out (or out of centre) it cuts the image and the diffraction.
- Undo: the other action.

## objective_aperture_move (dx, dy in µm; at most 5 a move, 100 in a session)
- Does: moves the objective aperture. In diffraction its shadow moves around the central beam.
- Use: objective-aperture only: the central beam at the shadow's centre, within 1 % of the picture width.
- Check first: the shadow is seen (aperture in, diffraction, short exposure); which way x and y go is unknown until
  tried.
- Risk: the shadow off the picture; hysteresis: a move back may not land where it started.
- Undo: the same move reversed (approximately).

## magnification_step in diffraction
- Does: in diffraction it changes the camera length: the pattern and the aperture shadow grow or shrink.
- Use: when the shadow does not fit the picture, or is too small to centre.
- Undo: the opposite step.
