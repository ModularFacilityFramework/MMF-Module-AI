---
name: cryosparc-job-nu-refine
description: How to set up, read and fix a cryoSPARC Non-Uniform Refinement job (gold-standard global refinement with a locally varying filter), including FSC, mask, cFAR and per-particle scale checks.
when: Load when a user asks about a Non-Uniform (NU) Refinement, its FSC curves, masks, resolution, anisotropy or cFAR, or how to improve a consensus map.
examples:
  - "My NU refinement FSC never drops to zero. Why?"
  - "What does a cFAR of 0.3 mean for my map?"
  - "Should I turn on per-particle defocus in NU refinement?"
  - "The corrected FSC curve dips away from the tight curve. Is my mask bad?"
---
# Non-Uniform Refinement

## Goal
Align all particles globally to a reference using independent half sets (gold standard) and filter the map region by region rather than with one filter. Ordered parts keep high resolution while disordered parts (micelle, flexible domains) are smoothed. Usually the best choice for membrane proteins and particles with uneven order; for large rigid particles such as viruses, Homogeneous Refinement is often as good and cheaper.

## Inputs and outputs
- Inputs: particles with CTF (no poses needed); "Initial Volume" (used only for the first iteration, after low-pass to "Initial lowpass resolution (A)"); optional static mask, which replaces dynamic masking for alignment only.
- Outputs: particles with new poses (and refined CTF values if turned on); refined volume: map (filtered to GSFSC resolution), map_sharp (B-factor from the Guinier plot), half maps, refinement and FSC masks (v5+: mask_refine, mask_fsc, mask_fsc_auto); plots.

## What a good result looks like
- FSC: curves fall to 0 before Nyquist. The corrected curve follows the tight/mask curve; a sharp dip at the phase-randomisation cutoff is normal. GSFSC resolution is read at 0.143.
- Mask check: if the corrected curve drops away from the tight curve and stays apart, the FSC mask is too tight; a dip that rejoins is mildly tight.
- A dip around 9-5 A is expected for membrane proteins in micelles or nanodiscs.
- cFAR (Orientation Diagnostics) of 0.5 or above suggests an isotropic map; below 0.5 points to preferred orientation or junk. SCF* below 0.81 points to preferred orientation. Low cFAR with high SCF* suggests junk rather than missing views.
- Per-particle scale histogram roughly one peak. A second, low-scale peak suggests contaminants or two ice-thickness populations.
- Map features match the resolution (side chains, helix pitch). The guide stresses that a better GSFSC number alone does not prove a better map: always look at the map at several contour levels.

## What to expect
- Run time drivers: particles, box size, "Adaptive Marginalization" (slower), "Disable auto batchsize" (much slower, little gain), "Low-Memory Mode" (slower, less GPU memory; for very large boxes). "GPU batch size of images" only affects memory, not results.
- The job stops when GSFSC stops improving; "Number of extra final passes" forces more.
- Normal: rising noise model at high frequency (dose weighting); dip in the corrected FSC at the cutoff.

## Poor result -> what to change
- Spikes or shells around the map (overfitting) -> clean the stack (Heterogeneous Refinement or ab-initio decoys), then re-run. Also "Non-uniform AWF" -> higher (default 3; keep at or above 1.5) for smoother, safer filtering.
- FSC stays above 0 up to Nyquist, no tail -> particles downsampled too much -> re-extract at a larger box (Fourier crop less).
- FSC stays high with a long tail to the right -> duplicate particles -> Remove Duplicate Particles.
- Several sharp bumps in the FSC -> wrong pixel size, voltage or Cs -> fix optics, then re-run.
- Corrected curve separates from tight -> FSC mask too tight -> make a wider, softer mask and recompute with Validation (FSC).
- Dynamic mask cuts density or alignment drifts -> "Dynamic mask threshold (0-1)", "Dynamic mask near (A)", "Dynamic mask far (A)" -> loosen; or supply a static mask; in v5+ "Use dynamic refinement mask" -> off (the guide says turning it off sometimes helps).
- Small or low-SNR particle aligns poorly -> "Adaptive Marginalization" -> on; "Batchsize snrfactor" -> up; "Initial lowpass resolution (A)" -> finer (default 30).
- Junk or poor particles drag the map down -> "Minimize over per-particle scale" -> on (whole-volume refinement); later remove low-scale particles with Subset Particles by Statistic.
- Resolution limited by CTF -> "Optimize per-particle defocus" and "Optimize per-group CTF params" -> on, but first check with separate Local and Global CTF Refinement jobs that the data benefit.
- Large particle already at high resolution -> "Do EWS correction" -> on, with the correct "EWS curvature sign".
- Pseudo-symmetric target -> "Symmetry relaxation method" -> maximization or marginalization, with "Number of extra final passes" -> up and "Maximum align resolution (A)" -> coarser, which can break pseudo-symmetry.
- Half maps of a symmetric particle end in different orientations, poor GSFSC despite good 2D -> "GSFSC split resolution (A)" -> adjust (default 20; keep as coarse as possible).
- Neighbours in crowded images -> "Window inner radius" / "Window outer radius" -> tighter.

## Traps
- Symmetry imposed too early: set "Symmetry" only once the order is certain. Symmetry relaxation "none" puts each particle in all symmetry positions and can make an invalid map if the target is not truly symmetric. Symmetric averaging blurs flexible or asymmetric parts.
- A poor initial volume (noisy, anisotropic, wrong) can give a poor final map.
- A static mask only affects alignment; FSC still uses a dynamic mask. A masked global refinement throws away input poses and can be worse than the input; use Local Refinement from consensus poses instead.
- Keep "Minimize over per-particle scale" off for masked or local refinements: missing density skews the scale.
- "Non-uniform refine enable" off makes it a Homogeneous Refinement; use that job instead.
- Streaks along one direction mean preferred orientation; usually needs new data or better picking, not more refinement.
- Particles Fourier-cropped for speed cap resolution at their Nyquist; re-extract at full size for the final map.
- When re-extracting particles with refined CTF, keep "Force re-extract CTFs from micrographs" off to keep the refined values.

## Sources
- https://guide.cryosparc.com/processing-data/all-job-types-in-cryosparc/3d-refinement/job-non-uniform-refinement-new
- https://guide.cryosparc.com/processing-data/tutorials-and-case-studies/tutorial-common-cryosparc-plots
- https://guide.cryosparc.com/processing-data/all-job-types-in-cryosparc/utilities/job-orientation-diagnostics
- https://guide.cryosparc.com/processing-data/tutorials-and-case-studies/case-study-dktx-bound-trpv1-empiar-10059
- https://cryosparc.com/blog/parameters-3d-refinement
- https://discuss.cryosparc.com/t/non-uniform-refinement-tuning-parameters/3819
