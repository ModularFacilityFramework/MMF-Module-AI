---
name: cryosparc-job-patch-motion
description: cryoSPARC Patch Motion Correction aligns movie frames (rigid and local), dose-weights them and writes micrographs; helps set up, check and fix it and its import settings.
when: Load when a user asks about motion correction, movie import settings (EER, gain reference, dose), motion plots, or a failed or odd Patch Motion job.
examples:
  - "Which Patch Motion settings should I use for my EER movies?"
  - "My micrographs have big light and dark stripes. Is the gain reference wrong?"
  - "How much motion is too much?"
  - "Patch Motion runs out of GPU memory. What can I change?"
---
# Patch Motion Correction

## Goal
Turn raw movies into motion-corrected, dose-weighted micrographs: one whole-frame (rigid) path per movie, then a smooth local motion model over overlapping 500 Å patches, then the shifted frames are summed. Defaults are tuned from the data.

## Inputs and outputs
- In: movies from Import Movies (.mrc, .tif, .eer, .mrc.bz2).
- Out: "Micrographs" (with rigid motion, needed later by Local and Reference Based Motion Correction) and "Micrographs incomplete" (failed; see Event Log).
- Optional: even/odd half-micrographs for the Micrograph Denoiser (v4.5 and later).
- Next: Patch CTF Estimation.

## What a good result looks like
- Trajectories in the log (first movies, "Number of movies to plot") are smooth, with the biggest steps in the first frames.
- "Total full-frame motion distance (pixels)" and "Full-frame motion curvature" are shown in Manually Curate Exposures. No official limit; a small forum example ran about 7 to 46 px (median about 15). Judge the spread within one dataset and drop clear outliers.
- Few or no incomplete micrographs.

## What to expect
- The tutorial gives under 10 s per movie and under 10 GB GPU memory on one GPU; a case study of about 5,600 movies took about 14 h on one GPU. "Number of GPUs to parallelize" splits the work.
- Time and memory grow with frames, EER fractions and upsampling (factor 4: very large images).

## Poor result -> what to change
- Out of GPU memory -> "Low-memory mode" -> on -> one movie at a time, slower, same result (advised under 16 GB). For EER, a lower "EER Upsampling Factor" also helps.
- Jagged fine trajectories, poor CTF fits later -> "B-factor during alignment" -> higher, and/or "Maximum alignment resolution (A)" -> larger Å value -> alignment follows signal, not noise. User reports, not official: test on a subset.
- Bad first or last frames -> "Start frame (included, 0-based)" up / "End frame (excluded, 0-based)" down -> drops them.
- Local motion too wobbly or too stiff -> "Override knots X" / "Override knots Y" / "Override knots Z" -> fewer for smoother, more for more freedom. Knots are not the patch count.
- Wrong total dose at import -> "Override e/A^2" -> correct total -> dose weighting uses it.
- Frames with unequal dose -> "Allow Variable Dose" -> on.
- Disk space -> "Save results in 16-bit floating point" -> on; super-resolution data -> "Output F-crop factor" -> 1/2.
- Denoiser planned -> "Output denoiser training data" -> on; "Num. movies for denoiser training data" about 100 is enough (default 200, about 12 GB for 4k frames).
- Trying settings -> "Only process this many movies" + fixed "Random seed".

## Traps
- EER pixel size: enter the physical (upsampling 1) size in "Raw pixel size (A)". cryoSPARC halves it itself for upsampling 2 (unlike RELION), so a halved value after import is normal; box sizes are then in the smaller pixels.
- EER settings are in Import Movies: "EER Number of Fractions" (guide default 40) and "EER Upsampling Factor" (1, 2 or 4). Too many fractions cost memory and time, too few under-correct motion. Dose per fraction = total dose / fractions; a staff reply suggested about 0.8-1 e/A^2 per fraction.
- Super-resolution TIFF: import at the super-resolution pixel size, then usually F-crop 1/2. One user fixed a poor EER fit by going to upsampling 1 and F-crop 1.
- Gain orientation: wrong orientation shows as large light/dark stripes in the import thumbnails. Fix with "Flip gain ref & defect file in X?", "Flip gain ref & defect file in Y?" or "Rotate gain ref?" (90 degree steps). Gain pixels that are exactly zero count as defects. cryoSPARC rescales EER gain for upsampling itself; do not pre-scale.
- "Total exposure dose (e/A^2)" is the total over all frames, not per frame.
- Keep the gain file out of the movie wildcard; do not move raw movies mid-run (they are linked).
- "Skip header check" can hide movies with different frame counts, which breaks Reference Based Motion Correction.
- Patch Motion from before v4.5 gives no denoiser training data or background subtraction.
- Forum defaults (B-factor 500, alignment resolution 5 Å) are from older versions; check the job builder.

## Sources
- https://guide.cryosparc.com/processing-data/all-job-types-in-cryosparc/motion-correction/job-patch-motion-correction
- https://guide.cryosparc.com/processing-data/tutorials-and-case-studies/tutorial-patch-motion-and-patch-ctf
- https://guide.cryosparc.com/processing-data/all-job-types-in-cryosparc/import/job-import-movies
- https://guide.cryosparc.com/processing-data/tutorials-and-case-studies/tutorial-eer-file-support
- https://guide.cryosparc.com/processing-data/tutorials-and-case-studies/case-study-end-to-end-processing-of-an-inactive-gpcr-empiar-10668
- https://discuss.cryosparc.com/t/traceback-error-when-running-tutorial-data-during-ctf-estimation-step/8785
- https://discuss.cryosparc.com/t/error-while-importing-movies-in-cryosparc-v4-0-1/9728
- https://discuss.cryosparc.com/t/coarse-vs-fine-smoothing-in-patch-motion/5086
- https://discuss.cryosparc.com/t/patch-motion-correction-for-eer-files/9837
- https://discuss.cryosparc.com/t/how-to-apply-mrc-gain-reference-file-for-eer-images/10486
- https://discuss.cryosparc.com/t/about-pixel-size-in-importing-eer-format-movies/10224
- https://discuss.cryosparc.com/t/upgraded-to-v5-0-6-no-route-to-host/25052
