---
name: cryosparc-parameters
description: Chooses cryoSPARC processing parameters for the person's own data - particle diameter, box and Fourier crop from the real pixel size, picking thresholds, number of 2D and 3D classes, symmetry, masks - checked against the dataset's facts (microscope, camera, pixel size, dose) and the cryoSPARC guide and forum.
groups: cryoEM
command: params
when: The person asks which parameters, settings or values to use for a cryoSPARC job - box size, extraction binning or Fourier crop, particle diameter, picking thresholds, number of classes, symmetry, masks, number of particles - or how to set up the next processing step.
examples:
  - /params P67 W2
  - What box size should I use for a 12 nm particle?
  - How many 2D classes for 400k particles?
  - Which symmetry and mask for the refinement?
  - What picking thresholds for the blob picker?
---
# Choose parameters for the person's data

## Steps
1. **Facts first** (never assume them): the pixel size and the EER upsampling from the Import Movies job
   (`cryosparc_job_details` or `cryosparc_job_results`) or `cryosparc_export_options`; the microscope and camera
   (`cryoem_microscope`, `cryoem_camera`); the particle size from the person or the literature (`structure-literature-check`).
2. **Box, Fourier crop, pixel, field of view, Nyquist: call `cryoem_box_plan`** with the project and an Extract or
   Patch Motion job of the workspace (it reads the real micrograph pixel from the job's output), or with the pixel size
   the person gave, the particle diameter and the resolution hoped for (only if the person gave one: never invent a
   target). With no target, give the table for fast 2D / ab initio and for a final refinement without crop first; you may
   ask about the target after the answer, never instead of it. Copy its table and numbers exactly; never
   compute them yourself, never from the import pixel and the upsampling. For the other parameters use the rules in
   `processing-rules.md` (read_skill_file).
3. **Check** against the cryoSPARC guide or forum with `cryoem_search` when a choice is not routine (very small or very
   large particle, membrane protein, filament, low symmetry, unusual camera mode).
4. **Answer** with a short table: parameter (as cryoSPARC names it), value, why. Say which values are defaults. Offer to
   plan the job (only the approved job types, after the person's click).

## Do not
- take the pixel size or the microscope from a title or from what is usual;
- give a box that is not even, or a Fourier crop larger than the box;
- give values without saying where they come from;
- write narration ("Let me ..."): give the answer only.
