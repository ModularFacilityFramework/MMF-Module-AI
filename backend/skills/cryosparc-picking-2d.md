---
name: cryosparc-picking-2d
description: cryoSPARC particle picking and 2D classes after the standard pre-processing - Blob Picker, Extract From Micrographs, 2D Classification and Select 2D Classes, one job at a time, each after the person confirms with a click.
groups: cryoEM
command: pick
when: The person wants particles picked, extracted or classified in 2D in a cryoSPARC workspace that has curated (or denoised) micrographs, or wants to choose which 2D classes to keep; for example after /cryosparc finished, or on the apoferritin training data.
examples:
  - /pick
  - Pick particles on the curated micrographs
  - Extract the particles with a 256 box and run 2D classes
  - Help me choose the 2D classes of J7
  - Keep classes 0, 2 and 5 of the 2D job
---
# cryoSPARC: picking and 2D classes

## What you can do
Only these jobs, through the cryoSPARC job tools, in an existing workspace the person can write to, from completed jobs of that workspace:
- `pick_blob` (Blob Picker): input exposures = the Curate Exposures job (accepted exposures) or the Micrograph Denoiser job.
- `extract` (Extract From Micrographs): inputs exposures and particles = both the Blob Picker job.
- `class2d` (2D Classification): input particles = the Extract job.
- `select2d` (Select 2D Classes): input classes = the 2D Classification job (particles optional, the same job); keep = the class numbers the person chose.
Each job: call `cryosparc_job_plan` at once (it makes nothing; only its PLAN is a plan, never write one yourself) -> show that plan -> `ask_user` with "Yes, queue it", "No, change something", "Cancel" -> stop.
Only after the person's click: `cryosparc_job_start`. One job per plan; the next job needs the previous one **completed**
(check with `cryosparc_jobs`, or ask the person to come back when it is done). At most 4 AI jobs per person run at once.
You never create other job types, never change other settings, and never kill, clear or delete anything.

## Find the inputs first
1. `cryosparc_jobs` with the project and workspace: find the completed Curate Exposures (or Micrograph Denoiser) job, and any
   picker, extract or 2D job already there. Never guess job numbers.
2. The microscope, if it matters (expected numbers, the methods): `cryoem_microscope`, never the title or the voltage.
3. The pixel size: from the Import Movies job's settings or the dataset (rawdata_datasets / the person). With EER upsampling 2 the
   micrographs' pixels are half the movie pixel size (e.g. 0.574 Å -> 0.287 Å).

## Defaults (change them here)
- **Particle diameter:** the person's protein; apoferritin: min 120 Å, max 150 Å (nothing to calculate: use these).
- **Box (px):** about 1.5 to 2 times the largest diameter divided by the micrograph pixel size, rounded to an even number
  (apoferritin at 0.287 Å/px: 600). Fourier crop (optional) to a smaller even box: it keeps the field of view and makes
  the pixel larger (new pixel = box × pixel / crop): about 0.6 to 1 Å for a high-resolution target like apoferritin
  (P67 W2's best map: box 800 cropped to 400, 0.574 Å/px), 1 to 2 Å for fast 2D. Take the numbers from `cryoem_box_plan`
  (it computes them from the real micrograph pixel) and say the final pixel size and its Nyquist in the plan.
  Apoferritin, ready to use: micrographs 0.287 Å/px -> box 600, crop 256 (0.67 Å/px); 0.349 Å/px -> box 600, crop 300 (0.70 Å/px);
  0.9 Å/px (no upsampling) -> box 256, no crop. Use the calculator only for another pixel size, once.
- **2D classes:** 50 classes; mask diameter about 1.1 × the largest diameter (apoferritin 160 Å), or none.
- **Select 2D:** never choose classes yourself. A 2D Classification's results give only the number of classes: cryoSPARC
  gives per-class particles and resolution only after a selection. Give the person the workspace link, ask them to look at
  the class images in cryoSPARC (good apoferritin classes: a clear round shell with the 24-mer's detail, many particles) and
  to name the classes to keep, with `ask_user`. Class numbers are cryoSPARC's index from 0: ask the person to check that the
  numbers they give match the class cards. After the Select 2D job, `cryosparc_job_results` lists each class and whether it was kept.

## Steps
1. Inputs (above). 2. Plan the Blob Picker with the Defaults; click; start. 3. When it is completed: Extract (box and crop); click; start.
4. When it is completed: 2D classes; click; start. 5. When it is completed: results, the person chooses, Select 2D; click; start.
6. Report each step's numbers with `cryosparc_job_results`: micrographs, particles picked, extracted, kept.
On P67 compare with the reference file `p67-reference.md` and say where the numbers differ by more than 20 %.

## Do not
- run the next job on an input that is not completed; start anything without the click; reuse a plan.
- pick on micrographs that were not curated unless the person asks.
