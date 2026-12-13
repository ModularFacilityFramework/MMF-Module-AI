---
name: cryosparc-parameters
description: Chooses cryoSPARC processing parameters for the person's own data - particle diameter, box and Fourier crop from the real pixel size, picking thresholds, number of 2D and 3D classes, symmetry, masks - checked against the dataset's facts (microscope, camera, pixel size, dose) and the cryoSPARC guide and forum.
command: params
when: The person asks which parameters, settings or values to use for a cryoSPARC job - box size, extraction binning or Fourier crop, particle diameter, picking thresholds, number of classes, symmetry, masks, number of particles - or how to set up the next processing step.
examples:
  - /params P12 W3
  - What box size should I use for a 12 nm particle?
  - How many 2D classes for 400k particles?
  - Which symmetry and mask for the refinement?
  - What picking thresholds for the blob picker?
---
# Choose parameters for the person's data

## Facts and names
- Parameter, tab and menu names: only from `processing-rules.md` (cryoSPARC names), the job's own details or a page read.
- Sample, species, instrument: only from the records, saying which. Quote pages exactly; nothing added inside quotes.
- Answer once: no sentence twice, one closing question at most, no narration ("I'll ...", "Since you ...").

## Steps
1. **What is there already**: `cryosparc_jobs` for the workspace: the Extract job(s) and the refinements. Read the best
   refinement's resolution with `cryosparc_job_results` (none if nothing was refined yet).
2. **Box and Fourier crop: call `cryoem_box_plan`** with the project and the workspace's Extract job (it reads the real
   micrograph pixel, works out the resolution to aim for from the workspace's best refinement, and judges that
   extraction) and the particle diameter. Give target_resolution_A only if the person names one. With no Extract job,
   give the Patch Motion job, or the pixel size the person gave. Copy its numbers and its verdict exactly; never compute
   them yourself. The upsampled pixel (EER x2) and the physical pixel are as the tool names them.
3. **Answer in this order**: (a) the existing extraction and whether it is sensible (the tool's verdict); (b) what to use
   for 2D / ab initio and for refinement, from the table, and why; (c) other parameters from `processing-rules.md`
   (read_skill_file) when asked. Use `cryoem_search` for anything not routine.
4. If the person asked to run it, queue it with `cryosparc_job_plan` (approved job types only; it queues at once). Otherwise name the job in one sentence; they can say "run it".

## Do not
- take the pixel size or the microscope from a title or from what is usual;
- give a box that is not even, or a Fourier crop larger than the box;
- give values without saying where they come from;
- write narration ("Let me ..."): give the answer only;
- recommend refining at an upsampled or super-resolution pixel, or say a refinement "downsamples internally";
- say that a Fourier crop upsamples (it bins).
