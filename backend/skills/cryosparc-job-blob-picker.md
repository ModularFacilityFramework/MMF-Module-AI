---
name: cryosparc-job-blob-picker
description: How cryoSPARC Blob Picker finds particles with Gaussian blob templates, how to set its diameters and how to tell if the picks are good.
when: Load when a user sets up or reviews a Blob Picker (or Blob Picker Tuner) job, or asks why blob picks are poor.
examples:
  - What minimum and maximum particle diameter should I use in Blob Picker?
  - Should I use circular, elliptical or ring blobs for my sample?
  - My blob picks land on ice and carbon, what can I do?
---
# Blob Picker
## Goal
A quick, template-free first set of picks for a new sample. It avoids template bias, checks data quality and produces particles for a first 2D Classification, whose class averages then become templates for Template Picker.
## Inputs and outputs
- In: motion-corrected micrographs (with CTF estimates for later steps); denoised micrographs if a Micrograph Denoiser job was run.
- Out: particle locations only (not images). Next: Inspect Particle Picks (and optionally Micrograph Junk Detector), then Extract from Micrographs.
## What a good result looks like
- On a low-pass filtered micrograph most real particles have a pick; picks are spread across the ice, not stacked on edges, carbon or ice crystals.
- Blob picks are rarely well centred: they tend to sit on the densest part of the particle. That is normal; 2D and 3D alignment re-centre them.
- Expect many false picks; the Power vs NCC histogram in Inspect Picks should show a cluster of real particles that can be separated with thresholds.
## What to expect
- Fast. Blob picking is the least accurate picker: it picks anything Gaussian-like and does poorly when particles do not look like blobs.
- Circular mode: older versions use 3 blobs (min, mid, max); v5+ uses 2-10 blobs set by `Blob size spacing (A)` (blank = 20 A).
## Poor result -> what to change
- Many picks on empty ice, few on particles -> check `Minimum particle diameter (A)` / `Maximum particle diameter (A)` against a measured particle (use the measuring tool in a micrograph viewer); a range just around the true size works (guide example: 120 A particle -> 100-130 A).
- Elongated or flat particles missed -> use elliptical blobs: "Stretch" mode for rods, "Squeeze" for flat disks.
- Hollow particles (rings, cages) picked off-centre -> ring blob, with min and max diameter bounding the ring density.
- Noisy micrographs, poor contrast -> turn on `Pick on denoised micrographs` (particles are still extracted from raw micrographs; the guide says picks on denoised images are almost always better).
- Picks on gold, carbon, ice crystals -> v5.1+: `Use junk mask` (needs junk masking from Micrograph Junk Detector); otherwise remove them with the high Power threshold in Inspect Picks.
- Hard to guess the settings -> Blob Picker Tuner: label 15-40 particles by hand (include neighbours so spacing is learnt) and let it grid-search sizes and thresholds.
## Traps
- Mixing circular, elliptical and ring modes in one job is not recommended (different normalisation); run separate jobs and combine picks later.
- Blob picks are not centred on the particle; do not use them directly as templates. Let 2D Classification centre them first.
- Picking too strictly loses rare views; keep some junk at this stage and clean in 2D/3D.
- Plan to re-pick with Template Picker once clean 2D classes exist: template picks are better centred and have less junk.
## Sources
- https://guide.cryosparc.com/processing-data/all-job-types-in-cryosparc/particle-picking/job-blob-picker
- https://guide.cryosparc.com/processing-data/all-job-types-in-cryosparc/particle-picking/job-blob-picker-tuner
- https://guide.cryosparc.com/processing-data/get-started-with-cryosparc-introductory-tutorial
- https://guide.cryosparc.com/processing-data/tutorials-and-case-studies/case-study-dktx-bound-trpv1-empiar-10059
- https://guide.cryosparc.com/application-guide/interactive-jobs
