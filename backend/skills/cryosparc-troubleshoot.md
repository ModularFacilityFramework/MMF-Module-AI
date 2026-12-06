---
name: cryosparc-troubleshoot
description: Diagnoses a failed, stuck or poor cryoSPARC job on the person's own data - reads the job's error, event log, parameters and inputs, checks the facts (microscope, camera, pixel size, box), searches the cryoSPARC forum and guide for the same error, and gives the cause and the fix with links.
groups: cryoEM
command: diagnose
when: A cryoSPARC job failed, stopped, is stuck in queued or waiting, ran out of memory, gave an error or traceback, or gave a poor or strange result, and the person wants to know why and what to do; or the person pastes a cryoSPARC error message.
examples:
  - /diagnose P67 J84
  - Why did my extraction job fail?
  - J120 says cufftAllocFailed, what should I do?
  - My 2D classes are all junk, what went wrong?
  - The job has been queued for hours
---
# Diagnose a cryoSPARC job

## Steps
1. **Read the job**: `cryosparc_job_details` (project and job). Note the status, the ERROR, the last event-log lines
   (the first error line and the line before it matter most), the parameters changed from the default, the inputs and
   the GPUs. For a poor result also read `cryosparc_job_results`. Never guess job numbers: `cryosparc_jobs` lists them.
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

## Common causes (check, do not assume)
- Out of GPU memory (cufftAllocFailed, CUDA out of memory): box too large; Fourier crop at extraction, fewer GPUs per
  job sharing a card, or the low-memory mode of the job.
- Queued for long: no free GPU on the lane, or the person's GPU limit; not an error.
- Waiting: Curate Exposures without a cut-off, Select 2D without a selection: a person must act.
- Inputs: particles from one job with micrographs of another; a missing or wrong gain (flip/rotation); wrong pixel size.
- Junk 2D classes: wrong particle diameter or box, too few particles per class, picking on ice or carbon, wrong
  pixel size, or heterogeneous data needing more rounds.
