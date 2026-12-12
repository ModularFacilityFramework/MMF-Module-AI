---
name: tem-control-reference
description: What every TemControl action does on a Thermo Fisher Tundra cryo-TEM, when to use it, what to check first, its consequences and risks, and how to undo it. Given automatically to every live session of a TemControl skill; also for questions about driving the microscope.
when: Questions about what a TemControl action or a microscope control (column valves, screen, beam stopper, blanker, exposure, intensity, spot size, magnification, focus, stigmators, stage, normalise) does, its risks, or how to undo it.
---
# TemControl actions on a Tundra cryo-TEM

Before every action, give a one-line reason: why this action, and what you expect to see in the next frame. For
actions marked RISK, the line also says "risk:" and the risk. If the next frame is not what you expected, find out
why before going on. Change one thing at a time, in small steps, and check the frame after each.
Safe order to find a beam: valves open (vacuum ready), beam unblanked, screen in, beam stopper out, then exposure,
then intensity or spot size, then magnification. Readings that say a check failed (vacuum not ready, an error) mean
you stop and tell the operator: never force an action.

## open_column_valves / close_column_valves (RISK)
- Does: opens or closes the valves between the electron gun and the column. Closed: no beam anywhere.
- Use: open at the start when the frame is dark and the valves read closed; close at the end, or on any vacuum fault.
- Check first: the column vacuum is ready (TemControl's readings, when it gives them); the readings show no error.
- Risk: opening with bad vacuum can harm the gun and the column; the interlock may close them again. Closing stops
  the beam: every beam measurement in progress is lost.
- Undo: the other action. Never open them again right after they closed by themselves: tell the operator.

## blank_beam / unblank_beam
- Does: deflects the beam away above the sample (blank) or lets it through (unblank). The valves stay open.
- Use: unblank when the valves are open but the frame is dark and the blanker reads on; blank to protect the sample
  while waiting.
- Check first: unblanked, the sample takes dose at once: know the intensity and spot size first.
- Risk: unblanked with a focused, intense beam: beam damage to the ice and sample.
- Undo: the other action.

## insert_screen / retract_screen (retract: RISK)
- Does: the fluorescent screen, seen by the Flucam. In: the beam lands on the screen. Out: the beam goes on to the
  camera below, and the Flucam shows nothing.
- Use: insert to see the beam on the Flucam; retract only when an exposure on the camera is wanted.
- Check first, before retract: the beam spread (not focused), or blanked; exposure settings sane.
- Risk: retracting with a focused, intense beam can saturate and damage the camera's detector.
- Undo: insert_screen.

## insert_beam_stopper / retract_beam_stopper
- Does: a small stop that blocks the central beam in front of the screen. In: the beam is hidden or cut.
- Use: retract it when the beam should be seen on the screen; insert it to protect the screen or camera from the
  direct beam (diffraction, very intense beam).
- Check first: retracting with an intense focused beam lets it all hit the screen: spread it first.
- Risk: low on the screen; a direct focused beam on a detector can damage it.
- Undo: the other action.

## exposure (ms, 0.1 to 400)
- Does: the Flucam's exposure time. Changes only the picture's brightness: no dose to the sample.
- Use: first fix for a dim or saturated picture. Camera max is 4095: at or near it the picture is saturated and the
  beam centre cannot be measured.
- Check first: the peak reading. Double or halve, not more, when unsure.
- Risk: none to the sample; a saturated picture gives wrong positions.
- Undo: set the previous value.

## intensity_change (at most 0.02 either way) / intensity_set (0 to 1)
- Does: the condenser excitation: spreads or concentrates the beam. Near crossover the beam is small and very
  intense; far from it, large and dim.
- Use: after exposure, to make the beam visible or to bring it to a size that fits the screen.
- Check first: which way crossover is (watch the beam shrink or grow after a small change).
- Risk: dose rate on the sample rises sharply near crossover: beam damage, saturation. intensity_set jumps: the beam
  can vanish or become dangerously intense; prefer small changes.
- Undo: the opposite change, or set the previous value.

## spot_size_step (-3 to 3) / spot_size_set (index 1 to 11)
- Does: the first condenser lens. A lower spot number gives more current (brighter, more dose); higher, less.
- Use: when exposure and intensity are not enough; one step at a time.
- Check first: the readings' spot size. A change can move the beam a little and change the intensity setting needed.
- Risk: more current: more dose and saturation.
- Undo: step back the same number.

## magnification_step (-3 to 3)
- Does: changes the projector and objective settings. The beam may move, change size or leave the screen.
- Use: one step down to find a lost beam (wider view), centre it there, then step back up.
- Check first: what you are calibrating. Calibrations (beam shift, trackball) belong to one magnification: moves
  measured at another do not count.
- Risk: losing the beam; crossing between magnification ranges shifts it a lot (a normalise may be needed).
- Undo: the opposite step.

## focus_change (metres, at most 5 µm either way)
- Does: the objective lens focus (defocus). Sharpens or blurs the image; barely moves the beam.
- Use: imaging tasks only; not needed to find or centre the beam.
- Check first: the defocus reading.
- Risk: large changes move the image when the column is not perfectly aligned.
- Undo: the opposite change.

## stigmator_change (field Condenser, Objective or Diffraction; at most 0.05 each)
- Does: Condenser: makes the beam round (an oval beam is condenser astigmatism). Objective: image astigmatism.
  Diffraction: the diffraction pattern.
- Use: Condenser only, and only when the beam is clearly oval; never the Objective while calibrating the beam.
- Check first: the beam's shape at a few intensities (an oval that turns 90 degrees through crossover is astigmatism).
- Risk: small; wrong values make things worse and are slow to find again.
- Undo: the opposite change.

## beam_shift (px) / beam_shift_m (metres, at most 2 µm) / beam_shift_set (metres, absolute)
- Does: moves the beam with the deflectors, not the sample.
- Use: beam_shift to bring the measured beam centre to the frame centre and for calibration moves; beam_shift_set 0,0
  to return to the middle of the deflector range.
- Check first: the beam is seen and measured. Large shifts tilt the beam and add aberrations.
- Risk: the beam leaves the screen; beam_shift_set jumps.
- Undo: the opposite move, or set the previous value.

## stage_move (metres, at most 20 µm each way) (RISK)
- Does: moves the sample in x and y.
- Use: to go to a new area (a grid bar, broken ice or a dose-damaged area in view). Never to centre the beam: that
  is beam_shift.
- Check first: the magnification (a step at high magnification is a long way), where you are going, small steps.
- Risk: losing the area, moving onto a grid bar or a broken square, drift after the move, exposing new ice to the
  beam. The stage has backlash: a move back does not land exactly where it was.
- Undo: the opposite move (approximately).

## normalize_all (RISK)
- Does: cycles all lenses to remove hysteresis, so the same settings give the same optics again.
- Use: after large changes (magnification range, spot size) when the beam is not where it should be.
- Check first: you are ready for the beam to move: take a new frame and measure it again after.
- Risk: the beam moves and may leave the screen; earlier position measurements no longer hold.
- Undo: none; measure again.
