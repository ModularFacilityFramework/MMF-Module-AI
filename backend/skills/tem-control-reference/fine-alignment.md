# Fine alignment over carbon: Falcon measures, objective stigmator, coma-free

Used by fine-alignment-carbon at the data acquisition settings, screen out, Imaging, illuminated area at least 0.5 um
(TemControl refuses Falcon pictures otherwise). On failure or stop TemControl puts coma-free and beam tilt back.

## falcon_measure
- Does: a Falcon picture (1 s, binning 2) and TemControl's Thon-ring fit; the numbers come in the next turn's
  measurements.thon (ok, defocus_m with underfocus positive, astigmatism_m, astigmatism_angle_deg,
  astigmatism_fit_error, sectors_used, rings_to_A, error).
- Use: after every change, before judging astigmatism or defocus.
- Check first: screen out, carbon in view. Over and under focus cannot be told apart from one fit.
- Risk: dose on the area (carbon only). Undo: nothing to undo.

## coma_measure
- Does: beam tilt +x, -x, +y, -y at 1 mrad, a Falcon picture at each, then the tilt is put back; measurements.coma
  gives defocus_diff_x_m and defocus_diff_y_m (defocus at +tilt minus at -tilt).
- Use: coma-free alignment, after every coma_free_change.
- Risk: as falcon_measure. Undo: nothing to undo (the tilt is put back).

## stigmator_change, field Objective (dx, dy at most 0.05)
- Does: the objective stigmator: changes the astigmatism of the Thon rings.
- Use: until the astigmatism is below 1e-8 m with fit error below 0.9; measure after each move.
- Risk: large astigmatism makes the fit fail. Undo: the opposite move.

## coma_free_change (dx, dy; at most 0.001 a step, 0.05 from the start) (RISK)
- Does: the beam deflector alignment Tilt (Align_BT, coma-free). One TUI knob step is 0.0001.
- Use: until both coma defocus differences are below 5e-8 m; coma_measure after each move.
- Risk: a wrong coma-free alignment degrades every later image; it also changes the astigmatism a little.
- Undo: the opposite step, or alignments_restore.

## alignments_restore
- Does: coma-free and beam tilt back to where they were at the start of the run.
- Use: when coma-free got worse and does not come back, before stopping for the operator.

## focus_change in fine alignment
- About 1 um underfocus (0.6 to 1.6 um) for the Thon fit; no fit close to focus.
