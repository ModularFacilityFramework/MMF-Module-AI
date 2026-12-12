---
name: cryosparc-job-extract
description: How cryoSPARC Extract from Micrographs cuts particle images out of micrographs, and how to choose box size and Fourier-crop size.
when: Load when a user sets up or reviews Extract from Micrographs, asks about box size, downsampling, recentring or lost particles.
examples:
  - What box size should I use for a 120 A particle?
  - Should I Fourier crop my particles before 2D classification?
  - Why did extraction give fewer particles than I picked?
---
# Extract from Micrographs
## Goal
Write particle images (a particle stack) from picked locations, with a box large enough to hold the signal the CTF spreads out, and optionally a smaller downsampled copy for fast early jobs.
## Inputs and outputs
- In: motion-corrected micrographs (with CTF) and particle locations (from Inspect Picks, a picker, Junk Detector or a later job).
- Out: `Particles` (with a `blob` field, needed by 2D Classification); `Particles small` if `Second (small) F-crop box size (pix)` is set (CPU job, v4.0+).
## What a good result looks like
- Box at least about twice the particle diameter (tutorial); a case study gives 1.5-2.5x as a rough rule, more for high defocus or very high resolution.
- For early curation, Fourier-crop so the pixel size is about 2 A (Nyquist about 4 A); re-extract the clean set at full size before high-resolution refinement.
- The number extracted is a little lower than the number picked (edge particles dropped): normal. The event log says how many.
## What to expect
- Speed is limited by disk reading and writing; CPU and GPU versions are about equally fast. Parallelise with `Number of GPUs` or `Number of CPU cores`.
- `Save results in 16-bit floating point` halves disk use with no significant loss (guide recommends it always on, v4.4+).
## Poor result -> what to change
- Slow later jobs / huge stack -> set `Fourier-crop to box size (pix)` (for 2D, e.g. 256 -> 128 or 288 -> 64 in guide examples).
- Resolution later capped near Nyquist -> re-extract with a smaller pixel size (less or no cropping).
- Particles off-centre after 2D or 3D -> re-extract with `Recenter using aligned shifts` on (default); it updates locations from the 2D/3D shifts.
- Junk features (gold, carbon, ice) inside boxes -> v5.1+: `Noise-fill junk regions` and `Reject particles near junk` (need junk masking).
- Box too small (signal cut off, poor high resolution) -> larger `Extraction box size (pix)`.
- Box much too large -> more noise per image and much slower jobs; choose a smaller box or crop.
## Traps
- Box sizes must be even; prefer fast FFT sizes such as 64, 96, 128, 160, 192, 200, 224, 256, 288, 300, 320, 384, 400, 432, 448, 512 (full list in the guide).
- Do not extract before Local Motion Correction; that job extracts itself.
- Stacks imported without micrographs have no locations, so duplicate removal in 2D cannot work. If CTF correction was switched off upstream, re-extract with `Force re-extract CTFs from micrographs` on to restore it.
- A small Fourier-cropped stack sets a hard resolution limit (Nyquist = 2 x new pixel size).
## Sources
- https://guide.cryosparc.com/processing-data/all-job-types-in-cryosparc/extraction/job-extract-from-micrographs
- https://guide.cryosparc.com/processing-data/get-started-with-cryosparc-introductory-tutorial
- https://guide.cryosparc.com/processing-data/tutorials-and-case-studies/case-study-dktx-bound-trpv1-empiar-10059
- https://guide.cryosparc.com/processing-data/tutorials-and-case-studies/case-study-end-to-end-processing-of-an-inactive-gpcr-empiar-10668
- https://guide.cryosparc.com/processing-data/all-job-types-in-cryosparc/particle-curation/job-2d-classification
