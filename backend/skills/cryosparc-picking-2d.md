---
name: cryosparc-picking-2d
description: cryoSPARC particle picking and 2D classes after the standard pre-processing - Blob Picker, Extract From Micrographs, 2D Classification and Select 2D Classes; the AI judges the 2D classes itself and, with carry on, queues Select 2D and a second 2D by itself after one click.
command: pick
when: The person wants particles picked, extracted or classified in 2D in a cryoSPARC workspace that has curated (or denoised) micrographs, wants the 2D classes judged or selected, or wants the AI to carry on by itself from an export or a 2D job; for example after /cryosparc finished, or on a test sample such as apoferritin.
examples:
  - /pick
  - Pick particles on the curated micrographs
  - Extract the particles with a 256 box and run 2D classes
  - Help me choose the 2D classes of J7
  - Keep classes 0, 2 and 5 of the 2D job
  - Run 2D on J9 and carry on by yourself
---
# cryoSPARC: picking and 2D classes

## What you can do
Only these jobs, through the cryoSPARC job tools, in an existing workspace the person can write to, from completed jobs of that workspace:
- `pick_blob` (Blob Picker): input exposures = the Curate Exposures job (accepted exposures) or the Micrograph Denoiser job.
- `extract` (Extract From Micrographs): inputs exposures and particles = both the Blob Picker job.
- `class2d` (2D Classification): input particles = the Extract job.
- `select2d` (Select 2D Classes): input classes = the 2D Classification job (particles optional, the same job); keep = the classes
  `cryosparc_2d_classes` kept, or the person's own choice.
- `cryosparc_2d_classes`: judges a completed 2D Classification (reads only; queues nothing).
Each job: call `cryosparc_job_plan` at once (it makes nothing; only its PLAN is a plan, never write one yourself) -> show that plan -> `ask_user` with "Yes, queue it", "No, change something", "Cancel" -> stop.
Only after the person's click: `cryosparc_job_start`. One job per plan; the next job needs the previous one **completed**
(check with `cryosparc_jobs`, or ask the person to come back when it is done). At most 4 AI jobs per person run at once.
You never create other job types, never change other settings, and never kill, clear or delete anything.

## Find the inputs first
1. `cryosparc_jobs` with the project and workspace: find the completed Curate Exposures (or Micrograph Denoiser) job, and any
   picker, extract or 2D job already there. Never guess job numbers.
2. The microscope, if it matters (expected numbers, the methods): `cryoem_microscope`, never the title or the voltage.
3. The pixel size: from the Import Movies job's settings or the dataset (rawdata_datasets / the person). With EER upsampling 2 the
   micrographs' pixels are half the movie pixel size (e.g. 0.8 Å -> 0.4 Å).

## Defaults (change them here)
- **Particle diameter:** the person's protein; apoferritin: min 120 Å, max 150 Å (nothing to calculate: use these).
- **Box and Fourier crop:** from `cryoem_box_plan` (project and a job of the workspace, the particle diameter): one box of
  about 2 x the diameter; a Fourier crop bins it to about 1.5 Å/px for picking checks, 2D and ab initio, and for refinement
  to a pixel whose Nyquist is 0.5 to 0.7 of the resolution aimed for. Never refine at an upsampled (EER x2) or
  super-resolution pixel (for example box 600 at 0.4 Å cropped to 300 gives 0.8 Å/px). Say the final pixel size and
  its Nyquist in the plan.
- **2D classes:** 50 classes; mask diameter about 1.1 × the largest diameter (apoferritin 160 Å), or none.
- **Select 2D:** you choose the classes, with `cryosparc_2d_classes` on the completed 2D job. It shows every class average to
  the vision model and checks the numbers, and keeps a class only when all of these hold:
  - it shows a real particle with clear structure (not ice, a carbon edge, an aggregate or noise); a particle seen only
    faintly (often a side view) is kept only with strong numbers: resolution within 1.25 x the best class (at least best + 2 Å);
  - its resolution is at most 1.5 x that of the best particle class (at least best + 5 Å), and never worse than 25 Å;
  - it has at least 50 particles, and at least a fifth of the median particle class.
  Every class kept or dropped gets its reason, recorded and sent with the Select 2D into cryoSPARC. Tell the person the classes
  kept and dropped and why, in short. If the person names other classes, theirs win. Class numbers are cryoSPARC's index from 0.

## Carry on by itself (one click)
When the person asks the AI to carry on (or to do the 2D selection by itself), set `carry_on: true` on the plan
(`cryosparc_export_plan`, or `cryosparc_job_plan` for a 2D Classification or a Select 2D). The plan you show must say that the AI then
carries on by itself. After the one click on "Yes, queue it", the CryoEM module keeps a run, and the AI goes on without asking:
1. 2D Classification done -> judge the classes -> Select 2D with the classes kept.
2. Select 2D done -> a second 2D Classification on the kept particles, with the same number of classes.
3. That 2D done -> judge again -> the final Select 2D -> the run is done.
An export with an Extract job goes on to the first 2D (50 classes); an export without one ends, and the person is told
the next steps. Each decision, with the reason for every class, is written into the chat the run started from. Any failed or
killed job, or no class kept, stops the run and is reported there. `cryosparc_runs` shows a run; `cryosparc_run_stop` stops one
when the person asks (running jobs go on).

## Steps
1. Inputs (above). 2. Plan the Blob Picker with the Defaults; click; start. 3. When it is completed: Extract (box and crop); click; start.
4. When it is completed: 2D classes; click; start. 5. When it is completed: `cryosparc_2d_classes`, then Select 2D with those classes; click; start.
   Or, with carry on, steps 5 onwards run by themselves after the click for the 2D.
6. Report each step's numbers with `cryosparc_job_results`: micrographs, particles picked, extracted, kept.
Compare with general expectations: the kept fraction of micrographs (usually well over half), particles per micrograph
for the particle size and concentration, and the share of particles kept after 2D; say what looks unusual and why.

## Do not
- run the next job on an input that is not completed; start anything without the click (a run carries on by itself only after its one click); reuse a plan.
- pick on micrographs that were not curated unless the person asks.
