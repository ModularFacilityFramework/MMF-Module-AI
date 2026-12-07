---
name: cryosparc-validation
description: Checks a cryoSPARC map against a reference run of the same dataset and what the instrument usually gives - resolution (GSFSC 0.143), FSC, B-factor, particles, local resolution - writes the validation table and the materials and methods text from the jobs' own records.
groups: cryoEM
command: validate
when: The person asks how good a cryoSPARC map, refinement or run is, what resolution or B-factor a job reached, wants a validation or data-processing table, local resolution, a run compared with a reference (for example an earlier run of the same test dataset), or the processing part of materials and methods.
examples:
  - /validate J52
  - How good is the refinement J52?
  - Is the new apoferritin refinement as good as the reference?
  - Write the data processing table for this workspace
  - Run local resolution on the last refinement
---
# cryoSPARC: validation and the methods text

## Read, then compare
1. `cryosparc_jobs` for the workspace: the chain of completed jobs (import, motion, CTF, curate, picker, extract, 2D,
   select, ab initio, refinement, CTF refinement).
2. `cryosparc_job_results` for each step that has numbers: micrographs accepted, particles picked, extracted, selected,
   in the map; GSFSC 0.143 resolution and the FSC summary; Guinier B-factor; local resolution (min, median, max).
3. Local resolution: if none exists, offer `local_resolution` (inputs volume and mask = both the refinement job; defaults)
   with `cryosparc_job_plan`, the click ("Yes, queue it") and `cryosparc_job_start`, then read it when completed.
4. The reference: the run the person names, or else the best completed refinement of the same dataset in the records
   (another workspace of the same movies). Give pass or fail per check against it, with its job numbers.

## The checks and their tolerances
| Check | Pass |
|---|---|
| Curate | kept fraction at least 60 % of the micrographs |
| Particles in the map | within 20 % of the reference |
| Resolution (GSFSC 0.143) | within 0.2 Å of the reference, and plausible for the instrument |
| B-factor | within 30 % of the reference (compare the size: cryoSPARC gives it as a negative number) |
| Local resolution | median within 0.3 Å of the global resolution |
Without a reference, give the numbers and the instrument's plausible range, and say there is no reference.

## Writing it up
- The microscope: call `cryoem_microscope` for the workspace first and write it only as its VERDICT says; otherwise **[to check: microscope]**.
- The validation table: one row per check, the value, the reference, pass or fail, the job that gave it (for example P12 J52).
- Materials and methods (data processing paragraph), past tense: software and version (as the job records give it), every step with its
  settings and the numbers from the tools (micrographs, particles, box and pixel size, symmetry, resolution, B-factor).
  Anything no tool returned is **[to check]** (read the structural-biology-writing skill for papers and grants).
- Every number comes from a tool result, with its job number. Never invent one.
