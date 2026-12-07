---
name: cryosparc-troubleshoot
description: Diagnoses a failed, stuck or poor cryoSPARC job on the person's own data - reads the job's error, event log, parameters and inputs, checks the facts (microscope, camera, pixel size, box), searches the cryoSPARC forum and guide for the same error, and gives the cause and the fix with links.
groups: cryoEM
command: diagnose
when: A cryoSPARC job failed, stopped, is stuck in queued or waiting, ran out of memory, gave an error or traceback, or gave a poor or strange result, and the person wants to know why and what to do; or the person pastes a cryoSPARC error message.
examples:
  - /diagnose P12 J45
  - Why did my extraction job fail?
  - J46 says cufftAllocFailed, what should I do?
  - My 2D classes are all junk, what went wrong?
  - The job has been queued for hours
---
# Diagnose a cryoSPARC job

## No job named? Look for it, then answer
If the person describes a problem but names no project or job: first call `cryosparc_my_jobs` once (their own recent
failed, queued and running jobs, in one call; never walk projects and workspaces one by one) and read the likely one
with `cryosparc_job_details`. Search `cryoem_search` with the error words or the symptom. Give the causes and fixes from what
you read, with links; if you found the job, apply them to it. Ask for the project and job only if you found none, and
only after the answer.

## Terms
- cFAR = conical FSC area ratio (cryoSPARC's orientation diagnostics): about 1 isotropic, below about 0.5 suggests a
  preferred orientation; for high symmetry (for example apoferritin, O) it is computed on the symmetrised map (see `processing-rules.md`
  of the cryosparc-parameters skill, Orientation).
- A Fourier crop bins (downsamples) particles; Local CTF Refinement refines per-particle defocus, Global CTF Refinement
  beam tilt, trefoil, 4th-order aberrations and anisotropic magnification.

## Facts and names
- Parameter, tab and menu names: only from `processing-rules.md` (cryoSPARC names), the job's own details or a page read.
- Sample, species, instrument: only from the records, saying which. Quote pages exactly; nothing added inside quotes.
- Answer once: no sentence twice, one closing question at most, no narration ("I'll ...", "Since you ...").
- Never name internal tools or files in the answer (cryosparc_..., cryoem_..., slurm_..., processing-rules.md): say
  "the job's details", "the cluster status". Numbers (percentages, counts) and quoted cryoSPARC messages only from a
  record or a page read, with its link.

## Steps
1. **Read the job**: `cryosparc_job_details` (project and job). Note the status, the ERROR, the last event-log lines
   (the first error line and the line before it matter most), the parameters changed from the default, the inputs and
   the GPUs. For a poor result also read `cryosparc_job_results`. Never guess job numbers: `cryosparc_jobs` lists them.
   The job's details are enough: do not stop to look for its workspace, and never ask the person for it when the details
   came back. Use the workspace the details give (never another one) for the microscope, camera and dataset tools. If a tool cannot read another job, carry on with what you have.
2. **Check the facts** the job depends on: pixel size and box (from the inputs or the Import job), and when it matters
   the microscope and camera (`cryoem_microscope`, `cryoem_camera`). Many failures are a wrong pixel size, a box too
   large for the GPU, a missing gain, or inputs from the wrong job.
3. **Search** `cryoem_search` with the exact error words (the shortest specific part, without paths or numbers that
   are only this person's). For a poor result, search the symptom ("2D classes junk small particle").
4. **Answer**, short:
   - **What happened** (from the job's own lines, quoted briefly);
   - **Why** (most likely cause first; say what makes you think so: a line of the log, a parameter, a source);
   - **What to do**: concrete steps with parameter names and values; if a new job is needed, say which and offer to
     plan it (cryoSPARC job tools, only after the person's click). Never kill, clear or delete anything;
   - **Sources**: the forum posts or guide pages used, as links, with their date and cryoSPARC version if given.
5. If nothing explains it, say so, give what you checked, and suggest what to send to the facility (job report, log).

## Datasets
Link a job to a dataset only when a tool shows it (the Import job's dataset in `cryoem_microscope`'s "Datasets read", or
the export record). A dataset with a similar name, date or title is a guess: never offer it as the job's dataset.

## Common causes (check, do not assume)
- Out of GPU memory (cufftAllocFailed, CUDA out of memory): the box is too large for the GPU, or other processes use the
  same GPU. For an extraction a Fourier crop does not help (the full box is transformed first); see
  `processing-rules.md` (GPU memory errors). Particle numbers are not a cause.
- Queued for long: no free GPU on the lane, the person's GPU limit, or the job waits for its inputs to finish; not an
  error. Fixes that need the cryoSPARC command line or database (cryosparcm, icli, clear_job, database queries)
  are for the facility: tell the person to ask the facility. Node names and node states only for facility staff. Check the queue message in `cryosparc_jobs` / `cryosparc_job_details`, and the cluster with the SLURM tools if offered.
- FileNotFoundError on a movie or micrograph: the files the Import job linked were moved or renamed (cryoSPARC links, it
  does not copy). `cryoem_microscope` / `rawdata_datasets` show when a workspace's movies are no longer in a dataset MFF
  lists. Fix: make the old path valid again (ask the facility for a link from the old place) or re-import from the new
  place and redo the jobs after it.
- Waiting: Curate Exposures without a cut-off, Select 2D without a selection: a person must act.
- Inputs: particles from one job with micrographs of another; a missing or wrong gain (flip/rotation); wrong pixel size.
- Junk 2D classes: wrong particle diameter or box, too few particles per class, picking on ice or carbon, wrong
  pixel size, or heterogeneous data needing more rounds.
