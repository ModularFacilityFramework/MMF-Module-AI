---
name: cryosparc-error-psa-trim
description: Diagnoses cryoSPARC's CTF error "ValueError: Invalid scale value (0.0) for PSA_trim normalization. Micrograph may have insufficient signal" - usually blank micrographs from a motion correction that diverged - with read-only checks, and says the cause, the evidence and what to do.
when: Load when a person reports or a job shows "Invalid scale value (0.0) for PSA_trim normalization", "insufficient signal", micrographs in a CTF job's incomplete output, blank or black motion-corrected micrographs, or asks why some micrographs fail Patch CTF or CTFFIND.
examples:
  - "Patch CTF says Invalid scale value (0.0) for PSA_trim normalization. What is wrong?"
  - "Why are 12 micrographs incomplete in my CTF job?"
  - "Some of my motion-corrected micrographs are completely black."
  - "Can I check before CTF which micrographs will fail?"
---
# CTF error: "Invalid scale value (0.0) for PSA_trim normalization"

## What it means
The CTF job normalises each micrograph's power spectrum by its spread. A spread of 0 means the micrograph has no
signal at all: usually it is entirely zeros. The CTF job is right to drop it; the question is why the micrograph is
blank. The usual answer is upstream: the motion correction's alignment diverged on that movie, shifted the frames far
off the image and summed nothing. The motion job still says "completed" with 0 errors, so the failure is silent there
and only shows in CTF. The CTF job goes on with the other micrographs and completes; the failed ones go to its
"incomplete" output.

## The checks (all read only; nothing is queued)
First the job itself: its type comes from its own job record (the tool's result), never from its number or the
question. Job numbers repeat across projects. If the job named is not a CTF or motion job (for example a Select 2D),
say so in one sentence with the project and job as given, then go on: `cryosparc_exposure_failures` on that job finds
the CTF jobs upstream of it and the other CTF jobs of the project with failed micrographs, and diagnoses the one that
failed. Answer about that job (say how it relates to the one named). Never ask which job was meant; never explain this
error as if it were the job named.

Run `cryosparc_exposure_failures` with the project and the CTF job. It does the whole chain:
1. The CTF job's errors (how many, all the same message?) and its failed micrographs against the fine ones.
2. The upstream motion job's output: micrographs whose image has vmin = vmax = 0 are blank. Compare that list with
   the failed ones: when they are the same, the cause is upstream. This check needs no CTF job: give the motion
   job itself to find the micrographs that will fail before CTF runs.
3. The motion-corrected images of the failing ones: entirely zeros?
4. Their rigid motion trajectories: a largest shift above 1000 px means the alignment diverged (diverged ones reach
   enormous values, 1e31 px and more, against at most a few hundred px in good movies). Warnings in the motion job's
   log such as "overflow encountered in cast" and "invalid value encountered in divide" go with it; Python prints
   each once per worker process, so there are fewer of them than bad movies.
5. Where the failing movies were taken: the EPU acquisition position (the "Data_<id>" part of
   FoilHole_<hole>_Data_<id>_...) and the grid square. Failures on one position of the hole template point to
   collection (near the hole edge, ice or beam changing during the exposure).
6. Why those movies (only when the alignment diverged; `movies: true`, slower; TIFF and MRC movies, not EER): the
   raw frames of the failing movies against as many good ones. Signs of a movie with nothing stable to align: a count
   rate that rises during the exposure, and no consistent shift between the first and the last frames (random
   correlation peaks with a low SNR, where good movies mostly peak at 0). Some recordings end in one frame much
   brighter than the rest; the tool leaves it out. The frame-to-frame step of the mean count does not tell failing from
   good movies on its own, and a few good movies rise too: these signs support the diagnosis, the blank images and
   diverged trajectories decide it.

Thresholds: largest trajectory shift > 1000 px = diverged; vmin = vmax = 0 = blank. Use the tool's numbers; never
guess a count, a shift or a position.

## How to answer
In this order:
1. **Cause**: say plainly whether it is a CTF problem. Blank micrographs from a diverged motion correction are not.
2. **Evidence**: the numbers - errors, failed and fine micrographs (and the share lost), blank micrographs and whether
   they are the same ones, trajectory shifts of bad against good, the log warnings, the position or square they
   cluster on, and the raw-frame signs if read.
3. **What to do**:
   - Downstream is safe: the failed micrographs stay in the incomplete output; say the share lost.
   - If many fail, check whether they cluster on one EPU position or grid square: a template or position problem to
     fix at the next collection.
   - To skip the CTF errors, take micrographs with vmax = 0 out before CTF (Exposure Sets Tool or Manually Curate
     Exposures).
   - Re-running Patch Motion on only those exposures is optional; whether it recovers them is not known.

When the failing micrographs are NOT blank, this cause does not apply: they have an image with too little signal
(empty or thick ice, carbon, a broken area, a very low dose). Say so, and look at them and their power spectra
(skill cryosparc-job-patch-ctf).

If the tool is not available (an older CryoEM module), say which checks could not be made; `cryosparc_job_details`
still gives the CTF job's errors and log.
