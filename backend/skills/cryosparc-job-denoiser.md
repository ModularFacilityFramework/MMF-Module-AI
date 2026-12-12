---
name: cryosparc-job-denoiser
description: cryoSPARC Micrograph Denoiser (BETA) trains a Noise2Noise model on even/odd half-micrographs and writes high-contrast denoised micrographs for picking and viewing; helps set it up, judge the output and fix common errors.
when: Load when a user asks about denoising micrographs in cryoSPARC, picking on denoised images, denoiser training data, or a Micrograph Denoiser error.
examples:
  - "Why does the denoiser say my micrographs need background subtraction?"
  - "My denoised micrographs look flat and grey. What should I change?"
  - "Can I reuse a denoiser model on a new dataset?"
  - "Should I extract particles from the denoised micrographs?"
---
# Micrograph Denoiser (BETA)

## Goal
Make micrographs easier to see for picking and inspection. The model learns repeated, particle-like signal from pairs of independent half-micrographs (Noise2Noise) and boosts it while dimming noise, so the result has much more contrast than a low-pass filter. Denoised images are for picking and viewing only: extraction and reconstruction use the raw micrographs.

## Inputs and outputs
- In: micrographs from Patch Motion Correction (v4.5 or later, which does the background subtraction) with CTF estimates (the CTF input must be connected). Pixel size below 3 Å.
- Training data: even/odd half-micrographs from Patch Motion with "Output denoiser training data" on. At least 10 needed; about 100 recommended.
- Optional: "Denoise Model" input from an earlier denoiser job, to skip training.
- Out: "Denoised micrographs" (carries both denoised and raw images; Extract uses raw automatically), a model, and diagnostic plots.
- Typical order: Patch Motion, Patch CTF, Micrograph Denoiser, Blob or Template Picker, Inspect Picks (can switch raw/denoised view), Extract.

## What a good result looks like
- Clear micrographs where particles stand out against a smooth background.
- The "Normalization" plot shows an example micrograph after grey-level scaling; use it to judge "Greyscale normalization factor".
- Training and validation loss plots are not informative (staff): units are arbitrary and they do not track quality. Judge the images.

## What to expect
- Training is fairly quick: the guide's example, 200 epochs on 100 micrographs, took about 8 minutes.
- Robust to the number of training micrographs and to some ice or carbon; a poor grey-level setting hurts more.
- Training data costs disk: about one micrograph's worth per movie (about 12 GB for 200 4k movies in 16-bit).

## Poor result -> what to change
- Blurry or still noisy -> "Num training epochs" -> more -> the model has not converged.
- Flat, grey output -> "Greyscale normalization factor" (default 1.0) -> lower, per the guide's troubleshooting. Blotchy, blown-out contrast -> adjust it the other way. The guide is not consistent on direction (see Traps); change in small steps and look.
- Gold foil grids such as HexAuFoil -> "Greyscale normalization factor" lower.
- Edge artefacts -> "Crop micrograph edges (fraction)" -> higher -> trims each edge during training. Staff used 0.1 (with factor 0.5) on data without gain correction.
- Reusing a model trained on other data -> "Renormalize input greyscale" -> on.
- No training data and no time to rerun -> "Use pretrained model" -> on -> faster but usually worse than a trained model.
- Start training from the pretrained weights instead of random -> "Train from scratch" -> off.
- Junk (carbon, gold, ice) dominates (v5.1+) -> "Use junk mask" -> on, after the Junk Detector; then also turn on "Use junk mask" in the picker.
- Training set size -> "Number of mics for training" -> about 100.

## Traps
- "Input micrographs must be background-subtracted. Use Patch Motion." means the micrographs came from Patch Motion older than v4.5, another motion job, or outside cryoSPARC. Rerun Patch Motion (v4.5+) on about 100 movies with training data on, train, then denoise the full set; or use the pretrained model.
- Error that the input has no denoiser training data: rerun Patch Motion with "Output denoiser training data" on, or connect a model, or use the pretrained one.
- A missing CTF input also stops the job: connect Patch CTF output.
- High-magnification data: micrographs must cover at least about 1500 x 1500 Å. Binning does not help (smaller image, same area). No workaround yet.
- Do not extract from denoised micrographs. Topaz picks poorly on these images; use Topaz Denoise for Topaz.
- Blob picking on denoised micrographs works well, but blob size may need retuning; pick scores are then computed on denoised images.
- Guide inconsistency: one section links flat grey output to a factor that is too high, another seems to say the opposite. Trust what the images show.
- Training data needs movies; pre-aligned micrographs cannot train a model.

## Sources
- https://guide.cryosparc.com/processing-data/all-job-types-in-cryosparc/exposure-curation/job-micrograph-denoiser
- https://guide.cryosparc.com/processing-data/all-job-types-in-cryosparc/motion-correction/job-patch-motion-correction
- https://guide.cryosparc.com/processing-data/tutorials-and-case-studies/tutorial-junk-masking-during-preprocessing-v5.1+.md
- https://guide.cryosparc.com/processing-data/tutorials-and-case-studies/tutorial-common-cryosparc-plots
- https://discuss.cryosparc.com/t/assertion-error-when-running-micrograph-denoiser/14573
- https://discuss.cryosparc.com/t/applying-micrograph-denoiser-to-motion-corrected-data-query/14122
- https://discuss.cryosparc.com/t/not-able-to-run-micrograph-denoiser/17240
- https://discuss.cryosparc.com/t/valueerror-operands-could-not-be-broadcast-together-with-shapes-in-micrograph-denoiser/24274
