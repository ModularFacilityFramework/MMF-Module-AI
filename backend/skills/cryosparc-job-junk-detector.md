---
name: cryosparc-job-junk-detector
description: cryoSPARC Micrograph Junk Detector (BETA) labels carbon or gold edges, ice defects and contaminants on each micrograph with a pre-trained network, stores junk statistics and can reject picks near junk; helps run it, read its plots and use it for curation and junk masking.
when: Load when a user asks about removing carbon, ice crystals or contamination from micrographs or picks, the "% Junk" filter, junk masking, or a Junk Detector problem.
examples:
  - "How do I get rid of picks on the carbon edge?"
  - "The junk detector marks my particles as junk. What can I do?"
  - "Should I give the junk detector denoised micrographs?"
  - "How do I drop micrographs that are mostly carbon?"
---
# Micrograph Junk Detector (BETA)

## Goal
Find junk automatically. A neural network, pre-trained on hand-labelled micrographs from many datasets, labels every point of each micrograph as good ice or one of three junk types: carbon/gold support (hole edge), intrinsic ice defects (cracks, non-vitreous ice, graphene wrinkles) and extrinsic defects (ice crystals, ethane or other contaminants). The labels then remove bad micrographs, reject picks near junk, and (v5.1+) mask junk in later jobs.

## Inputs and outputs
- In: "Exposures" (micrographs motion-corrected in Patch Motion). Micrographs already labelled are not redone. Optional "Particles" to filter.
- It always works on the raw micrographs; connecting denoised ones is fine, cryoSPARC picks the raw version (staff).
- Out: "Labelled micrographs" (junk annotation plus statistics: junk area fraction and share of each type), "Particles Accepted", "Particles Rejected" (not split by type).
- Placement: after Patch Motion (and Patch CTF), and/or between picking and Extract From Micrographs. It can also clean already-extracted particles.

## What a good result looks like
- Plots: a bar chart of how many micrographs contain each junk type, a donut of total junk area per type, colour-coded images of the first 20 micrographs (uncoloured = good ice) and, with particles, red circles for rejected and white for accepted picks.
- Coloured areas match what you see: hole edges, crystals and contaminants are marked; particles are not.
- Tiny junk areas can show as about 0.1% in the area plot; that is expected.

## What to expect
- Fast: over 100 micrographs per minute on one GPU (v4.7 release notes).
- No training step; the model is fixed.
- Particle-related parameters do nothing unless particles are connected.

## Poor result -> what to change
- Picks too close to junk survive -> "Rejection distance from junk (A)" -> higher -> a pick is rejected if its centre is within this distance of any junk pixel. Type-specific distances exist under advanced parameters.
- Bright, high-contrast particles (or filaments) labelled as junk, so good neighbours are rejected -> "Min label area for particle rejection (A^2)" (v5.0+) -> above the area of one particle -> small junk spots stop rejecting picks. Staff also advise leaving the intrinsic junk type out when cleaning a particle stack.
- Micrographs mostly junk -> in Manually Curate Exposures use the "% Junk" filter.
- Junk ruins CTF fits, denoising or picking (v5.1+) -> turn on "Use junk mask" in Patch CTF, Micrograph Denoiser, Blob Picker or Template Picker. Related settings in the junk masking tutorial: "Junk mask dilation (+)/erosion (-) (A)" (default 20), "Junk mask soften width (A)" (default 50), "Max junk fraction in patch" (0.3-0.5 suggested), "Rejection distance from junk mask (A)" (default 100; about the particle's largest radius plus 10 Å, never below the radius nor above half the box), and "Noise-fill junk regions" for leftover junk in boxes.

## Traps
- Carbon is underestimated when it covers more than about half the field of view, and flat carbon in thick ice can be missed (forum, confirmed by staff as a known limit). Better targeting at the microscope is the real fix.
- On denoised filament data, filaments have been marked as junk.
- Junk masking is off by default; enable it in each job. The toggle only appears when the input carries the junk labels and mask settings. If the denoiser used the mask, turn it on in the picker too.
- With masking, patches left out of CTF fitting get extrapolated defocus; micrographs with too few good patches go to a rejected output.
- Without junk masking (before v5.1, or left off), pickers do not use the labels: run the detector on the picks before extraction.
- An early v4.7.0 bug failed without picks connected; fixed in 4.7.1.
- BETA job: check results visually.

## Sources
- https://guide.cryosparc.com/processing-data/all-job-types-in-cryosparc/exposure-curation/job-micrograph-junk-detector-beta
- https://guide.cryosparc.com/processing-data/tutorials-and-case-studies/tutorial-junk-masking-during-preprocessing-v5.1+.md
- https://guide.cryosparc.com/application-guide-v4.0+/interactive-jobs
- https://cryosparc.com/updates/v4.7.0
- https://discuss.cryosparc.com/t/ideal-input-for-the-junk-detector/16760
- https://discuss.cryosparc.com/t/junk-detetor-cant-detect-all-carbon/24346
- https://discuss.cryosparc.com/t/critique-of-table-about-exposure-curation-criteria/17674
