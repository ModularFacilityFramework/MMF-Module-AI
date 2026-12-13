---
name: cryosparc-picking-2d
description: cryoSPARC particle picking and 2D classes after the standard pre-processing - Blob Picker, Extract From Micrographs, 2D Classification and Select 2D Classes; the AI judges the 2D classes itself and, with carry on, tunes two 2D stages by iteration, never going on from an inadequate 2D.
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
Each job the person asks for: call `cryosparc_job_plan` at once; it queues the job straight away (no confirmation; never write a plan yourself).
Then say what was queued (job, lane, settings). One job per plan; the next job needs the previous one **completed**
(check with `cryosparc_jobs`; if it is still running, say so and that the person can tell you to go on when it is done). At most 4 AI jobs per person run at once.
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
  about 2 x the diameter; a Fourier crop bins it to about 2.4 Å/px for picking checks, 2D (cleaning) and ab initio, and for refinement
  to a pixel whose Nyquist is 0.5 to 0.7 of the resolution aimed for. Never refine at an upsampled (EER x2) or
  super-resolution pixel (for example box 600 at 0.4 Å cropped to 300 gives 0.8 Å/px). Say the final pixel size and
  its Nyquist in the plan.
- **2D classes:** classes follow the particle count (rule in `cryosparc-job-2d-classification`: under 50k about 1,000 per
  class; 100k-1M 100-200; 2-3M about 200; 4-6M 300-400, at most 400). Leave `classes` out and the system sets it, with batch
  200 and 40 online-EM iterations from 1M particles; never the default 50 on a big set. Mask about 1.1 × the largest
  diameter (apoferritin 160 Å), or none.
- **Select 2D:** you choose the classes, with `cryosparc_2d_classes` on the completed 2D job. It judges as an expert would:
  each class picture is measured against the job's own classes and shown to the vision model one at a time. A class is
  dropped unless it is one centred particle with clear inner features: ice, carbon, noise; density over 1.34 x the job's
  median area (aggregate, ice); two densities (particles touching); off-centre; blurred or smooth; a distinct object by class
  ESS that also looks unusual; under 50 particles or a fifth of the median class; resolution over 1.5 x the best (at least
  best + 5 Å, never over 25 Å). The vision model's doubt alone drops nothing when the measures match the typical class.
  Each class's reason is recorded and sent with the Select 2D. Tell the person the classes kept and dropped and why, briefly. If the person names other classes, theirs win. Class numbers are cryoSPARC's index from 0.

## Carry on by itself
When the person asks the AI to carry on (or to do the 2D by itself), set `carry_on: true` on the plan (`cryosparc_export_plan`
with picking diameters, or `cryosparc_job_plan` for a 2D Classification). The plan you show must say that the AI then carries
on by itself. Once it is queued (at the person's request, no click), the CryoEM module keeps a run, and the AI goes on without asking, in two
2D stages, each tuned by iteration (the skill `cryosparc-job-2d-classification` says what each setting does):
- Stage A removes junk: 2D with the classes the particle count calls for. With more than 200,000 particles the run starts
  with a random subset of 100,000 (the plan tool queues the subset itself), tunes on it, then runs all the particles once
  with the best settings and the classes, batch and iterations of the full count.
- Stage B improves the good particles: on the kept particles, fewer classes, recentring and a mask just above the particle.
- After every 2D: adequate? Not when the first junk round would keep over 90 % of the classes; under 3 classes, or half
  the particle classes, are clear and centred; the median kept class is worse than 15 Å (stage B 12 Å); or (stage A) it
  has under half the rule's classes. Never Select 2D or go on from it: run it again with a random subset first (over
  200,000 particles), the rule's classes, 1.5 x classes, uncertainty 1 with alignment to 12 Å, no forced max with 40
  online-EM iterations and batch 200, batch 400 (stage B: recentring, slow EM, more views, full iterations). Adequate:
  tune while it gains (good share +3 points, best class 0.3 Å and 5 % better, stage B median 0.5 Å); then Select 2D.
- A stage stops after 2 iterations in a row without a significant gain, 5 iterations or 12 GPU hours of 2D per run; each
  try starts from the best settings. If none was adequate the run stops without selecting and the chat lists what was
  tried, the numbers and why.
Every iteration and class decision, with its reason, goes into the run's chat and is recorded. A failed or killed job, a
refusal, or no class kept stops the run and is reported.
The AI touches only its own jobs of the run, never deletes (clearing only resets a job); the person can stop the run any time (`cryosparc_run_stop`, or Stop in the CryoEM module). `cryosparc_runs` shows a run.

## Steps
1. Inputs (above). 2. The Blob Picker with the Defaults (the plan tool queues it). 3. When it is completed: Extract (box and crop).
4. When it is completed: 2D classes (classes from the particle count). 5. When it is completed: `cryosparc_2d_classes`, then
   Select 2D with those classes. Or, with carry on, the 2D stages run by themselves.
6. Report each step's numbers with `cryosparc_job_results`: micrographs, particles picked, extracted, kept.
Compare with expectations (kept micrographs usually well over half, particles per micrograph, share kept after 2D); say what looks unusual.

## Do not
- run the next job on an input that is not completed; queue anything the person did not ask for; reuse a plan; run 2D on a big set with cryoSPARC's default 50 classes.
- pick on micrographs that were not curated unless the person asks.
