---
name: cryosparc-job-patch-ctf
description: cryoSPARC Patch CTF Estimation fits defocus, astigmatism and a local defocus landscape to each micrograph and reports CTF fit resolution and relative ice thickness; helps run it and judge the fits.
when: Load when a user asks about CTF estimation, defocus, astigmatism, CTF fit resolution, ice thickness, Thon rings, or a failed or poor Patch CTF job.
examples:
  - "Most of my micrographs fit worse than 5 Å. What is wrong?"
  - "What do the Patch CTF plots mean?"
  - "Is my ice too thick?"
  - "Should I change the defocus search range?"
---
# Patch CTF Estimation

## Goal
Estimate the CTF of each motion-corrected micrograph. Patch CTF first fits a rough defocus to the averaged power spectrum, then a full 2D CTF with astigmatism, then refines defocus per patch and fits a smooth surface, so tilted or bent ice gets a local defocus for each particle. No particle positions are needed.

## Inputs and outputs
- In: micrographs, usually from Patch Motion Correction.
- Out: "Micrographs processed" (with CTF; used for local CTF at extraction) and "Micrographs incomplete" (failed; see Event Log). In v5.1 with a junk mask, micrographs with too few usable patches go to a rejected output.
- Next: Manually Curate Exposures, then picking.

## What a good result looks like
- 1D search plot: one sharp peak.
- 2D defocus landscape: a smooth surface that follows the shape of the ice.
- CTF fit plot: power spectrum (black), fitted CTF (red) and their correlation (cyan). Title values: DF1 and DF2 (defocus on the two axes, Å), ANGAST (astigmatism angle, radians), PHASE, FIT.
- CTF fit resolution ("CTF fit resolution (A)") is where the correlation drops below 0.3 (green line). It predicts data quality; it is not a hard limit on final map resolution. Guide case studies: one dataset mostly better than 3.5 Å (3 Å cutoff removed about 10%); another used a 6 Å cutoff.
- "Average defocus (A)" should match the collection plan (this is the measured value, not the set one). Forum users call 0.5-3 µm reasonable for a 1-2 µm target.
- "Astigmatism (A)": no official limit; look for outliers. A small forum example ran about 100-260 Å.
- "Relative Ice Thickness": power in a band around 0.265 1/Å (the ice ring) against a wider band. Only compare within one dataset. A forum example clustered near 1.05; a user called values well above 1.1 very thick. Thin but not empty ice is best. v5.1 measures three bands.
- Also shown: "Defocus Range", "Defocus Tilt Angle (degrees)".

## What to expect
- About 1-3 s per micrograph on one GPU; "Number of GPUs to parallelize" splits the work.
- Diagnostic plots are made only for the first micrographs.
- The guide says the defaults are usually fine.

## Poor result -> what to change
- Fit drifts to a false minimum near focus, or a broad or double peak -> "Minimum search defocus (A)" up / "Maximum search defocus (A)" to fit the plan (forum defaults 1000 and 40000 Å) -> stops spurious solutions.
- Strong ice ring pulls the fit off -> "Maximum resolution (A)" (forum default 4) -> try a larger Å value. User advice; one user found it made things worse, so test on a subset.
- Very low-resolution features (carbon, gradients) disturb the fit -> "Minimum resolution (A)" (forum default 25) -> adjust.
- Landscape too bumpy, or too flat for tilted data -> "Override knots X" / "Override knots Y" -> fewer for smoother, more for more freedom; 1x1 gives one full-frame value. The patch count does not change.
- Carbon, gold or ice crystals in view (v5.1+) -> "Use junk mask" -> on, plus "Max junk fraction in patch" (tutorial suggests 0.3-0.5) -> junk patches are left out. In the tutorial this raised the share of micrographs fitting better than 5 Å from 57% to 86%.
- Phase plate data -> "Min. search phase-shift (rad)", "Max. search phase-shift (rad)" (also "Phase Plate Data" at import).
- Odd amplitude contrast -> "Amplitude Contrast" (forum default 0.1; typically 0.07 or 0.1 for cryo-EM).
- Trying settings -> "Only process this many movies" (the label says movies).

## Traps
- Many fits stuck around 25 Å or split into two groups: check the import first. Forum cases traced this to a wrong spherical aberration value or a wrong gain reference (fixing the gain raised the kept share from about 15% to 55%).
- Thick ice, carbon, crystalline ice and failed motion correction all give poor fits; plot "Average defocus (A)" and acquisition order against fit to spot patterns.
- "ValueError: Invalid scale value (0.0) for PSA_trim normalization. Micrograph may have insufficient signal": the micrograph is usually blank because the motion correction before it diverged; diagnose it with skill cryosparc-error-psa-trim (tool cryosparc_exposure_failures), not as a CTF setting.
- Overfocus and underfocus give similar scores; Patch CTF cannot reliably tell them apart.
- Ice thickness numbers differ between microscopes and setups; never carry a cutoff from one dataset to another.
- Defaults above come from an older forum dump; check the job builder of your version.

## Sources
- https://guide.cryosparc.com/processing-data/all-job-types-in-cryosparc/ctf-estimation/job-patch-ctf-estimation
- https://guide.cryosparc.com/processing-data/all-job-types-in-cryosparc/ctf-estimation.md
- https://guide.cryosparc.com/processing-data/tutorials-and-case-studies/tutorial-patch-motion-and-patch-ctf
- https://guide.cryosparc.com/processing-data/tutorials-and-case-studies/tutorial-junk-masking-during-preprocessing-v5.1+.md
- https://guide.cryosparc.com/processing-data/tutorials-and-case-studies/case-study-dktx-bound-trpv1-empiar-10059
- https://guide.cryosparc.com/processing-data/tutorials-and-case-studies/case-study-end-to-end-processing-of-an-inactive-gpcr-empiar-10668
- https://discuss.cryosparc.com/t/traceback-error-when-running-tutorial-data-during-ctf-estimation-step/8785
- https://discuss.cryosparc.com/t/discrete-ctf-fit-resolution-jumps/5303
- https://discuss.cryosparc.com/t/easy-way-to-remove-overfocus-mics/14592
- https://discuss.cryosparc.com/t/patch-based-ctf/3031
- https://discuss.cryosparc.com/t/3d-classification-gives-identical-classes/12226/15
- https://discuss.cryosparc.com/t/upgraded-to-v5-0-6-no-route-to-host/25052
