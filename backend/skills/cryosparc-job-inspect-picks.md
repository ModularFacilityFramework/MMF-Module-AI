---
name: cryosparc-job-inspect-picks
description: How to use cryoSPARC Inspect Particle Picks to remove false picks with NCC and Power score thresholds before extraction.
when: Load when a user is thresholding picks in Inspect Particle Picks, reading the NCC vs Power plot, or asks how strict to be.
examples:
  - How do I set the NCC and power thresholds in Inspect Picks?
  - What does the power score vs NCC histogram mean?
  - Can Inspect Picks run automatically without me clicking?
---
# Inspect Particle Picks
## Goal
Remove obviously bad picks (empty ice, carbon edges, ice crystals, aggregates) by thresholding pick scores, so fewer junk images are extracted and fewer 2D classes are needed later.
## Inputs and outputs
- In: picked particles and their micrographs (from Blob/Template Picker, or Junk Detector outputs).
- Out: accepted micrographs and particle locations (x, y only). Particle diameter and box size in the viewer are display only. Next: Extract from Micrographs.
## What a good result looks like
- Power vs NCC 2D histogram: real particles have high NCC (shape matches the template) and moderate-to-high Power. Too little Power = empty ice; very high Power = carbon edges, crystalline ice, aggregates, nanoparticles.
- After thresholds, picks on micrographs at low and high defocus both look right (pick scores are calibrated against defocus by default: `Calibrate Pick Score to CTF`, `Calibrate Power Score to CTF`).
- Guide example: curation removed almost half of 1.1M blob picks, halving disk use.
## What to expect
- Interactive: the job waits until you click Done. Changes are saved as you go.
- Scores differ between raw and denoised micrographs, because scores are computed on the denoised ones if present.
- v4.6+: `Auto Cluster` mode picks a cluster per defocus bin with mean Power closest to `Target power score` (default 50); designed for picks on denoised micrographs; runs without user input.
## Poor result -> what to change
- Picks remain on carbon or ice -> lower the upper Power slider until only junk disappears, then back off until all particles are picked again.
- Picks on empty ice -> raise the lower Power slider until empty-ice picks go, stopping before particles disappear.
- Many featureless picks -> raise the NCC slider slowly; stop just before good particles vanish, then step back.
- Thresholds good on one micrograph but bad on another -> check micrographs at low and high defocus; keep calibration on.
- Auto Cluster keeps the wrong cluster -> adjust `Target power score` (depends on particle size); reuse the value for similar samples.
## Traps
- Being too strict loses good particles and rare views; at this stage keeping some junk is better.
- Use a low-pass filter in the viewer to see particles; it does not change the output.
- Do not judge from one micrograph; check several.
## Sources
- https://guide.cryosparc.com/application-guide/interactive-jobs
- https://guide.cryosparc.com/processing-data/all-job-types-in-cryosparc/particle-picking/interactive-job-inspect-particle-picks
- https://guide.cryosparc.com/processing-data/tutorials-and-case-studies/tutorial-particle-picking-calibration
- https://guide.cryosparc.com/processing-data/tutorials-and-case-studies/tutorial-common-cryosparc-plots
- https://guide.cryosparc.com/processing-data/get-started-with-cryosparc-introductory-tutorial
- https://guide.cryosparc.com/processing-data/tutorials-and-case-studies/case-study-dktx-bound-trpv1-empiar-10059
