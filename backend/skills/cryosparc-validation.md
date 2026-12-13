---
name: cryosparc-validation
description: Checks a cryoSPARC map against what is usual for the sample and the microscope's voltage - resolution (GSFSC 0.143), FSC, B-factor, particles, local resolution - writes the validation table and the materials and methods text from the jobs' own records.
command: validate
when: The person asks how good a cryoSPARC map, refinement or run is, what resolution or B-factor a job reached, wants a validation or data-processing table, local resolution, a run compared with what is usual (for example an apoferritin test dataset), or the processing part of materials and methods.
examples:
  - /validate J52
  - How good is the refinement J52?
  - Is the new apoferritin refinement as good as it should be?
  - Write the data processing table for this workspace
  - Run local resolution on the last refinement
---
# cryoSPARC: validation and the methods text

## Read, then compare
1. `cryosparc_jobs` for the workspace: the chain of completed jobs (import, motion, CTF, curate, picker, extract, 2D,
   select, ab initio, refinement, CTF refinement).
2. `cryosparc_job_results` for each step that has numbers: micrographs accepted, particles picked, extracted, selected,
   in the map; GSFSC 0.143 resolution and the FSC summary; Guinier B-factor; local resolution (min, median, max).
3. Local resolution: if none exists and the person asked for it, queue `local_resolution` (inputs volume and mask = both the refinement job; defaults)
   with `cryosparc_job_plan` (it queues at once), then read it when completed; if they did not ask, say in one sentence that it is the next job (they can say "run it").
4. Compare with general expectations: the typical resolution and B-factor for the sample and the voltage (the
   cryosparc-parameters skill's `processing-rules.md`, read_skill_file: Resolution words, B-factor, Data quality; the
   voltage from `cryoem_microscope`), and Nyquist from the pixel size. Give pass or fail per check. A run the person
   names as their reference may be compared too, with its job numbers.

## The checks and their tolerances (decided 03/12/2026)
| Check | Pass |
|---|---|
| Curate | kept fraction at least 60 % of the micrographs |
| Particles in the map | enough for the resolution (no fixed number); within 20 % of a reference the person names |
| Resolution (GSFSC 0.143) | within the typical range for the sample and voltage (apoferritin: 300 kV about 1.2 to 2 Å, 200 kV about 1.7 to 2.5 Å, 100 kV about 2.5 to 3.5 Å; most proteins do worse), and coarser than Nyquist |
| B-factor | within the typical sizes for the voltage (compare the size: cryoSPARC gives it as a negative number) |
| Local resolution | median within 0.3 Å of the global resolution |
For a sample with no typical range in the rules, give the numbers and the voltage's plausible range, and say so.

## Writing it up
- The microscope: call `cryoem_microscope` for the workspace first and write it only as its VERDICT says; otherwise **[to check: microscope]**.
- The validation table: one row per check, the value, what is usual, pass or fail, the job that gave it (for example P12 J52).
- Materials and methods (data processing paragraph), past tense: software and version (cryoSPARC 5.1.2), every step with its
  settings and the numbers from the tools (micrographs, particles, box and pixel size, symmetry, resolution, B-factor).
  Anything no tool returned is **[to check]** (read the structural-biology-writing skill for papers and grants).
- Every number comes from a tool result, with its job number. Never invent one.
