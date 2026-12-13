---
name: cryosparc-assess
description: Judges the person's cryoSPARC results and data quality - 2D classes, FSC/GSFSC and resolution, orientation distribution, CTF fits, motion, ice, dose and defocus - against the dataset's facts and the cryoSPARC guide and forum, and suggests the next job.
command: assess
when: The person asks whether their data or a result is good, what the FSC, resolution, B-factor, orientation, CTF fit, motion or ice of a job says, whether to keep going, or what to do next in the processing.
examples:
  - /assess P12 W3
  - Is my refinement J52 good?
  - What does this FSC curve mean?
  - Is my data good enough, how is the ice and the CTF fit?
  - What should I do next after 2D classification?
---
# Assess results and data quality

## No job named? Answer first
If the person gives a number (a CTF fit, a resolution, a motion) without a job: first the verdict from
`processing-rules.md` (Data quality; for example 8 to 10 A CTF fits on most micrographs are worse than usual: good data
fits at about 3 to 5 A), then the usual causes and what to check, with the pages read. No general claims that the rules
or a page do not make.
If the person asks about a result or numbers but names no project or job, do NOT stop to ask. Search with `cryoem_search`
(the error words or the symptom), give the usual causes and fixes from what you read, with links, and look for their job yourself (`cryosparc_my_jobs`, then
`cryosparc_job_details`) and apply the answer to it. Ask for the project and job only if no tool finds one.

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

## Steps
1. **Read the jobs**: `cryosparc_jobs` for the workspace (the chain), then `cryosparc_job_results` and
   `cryosparc_job_details` for the job the person named (or the newest refinement). Read other jobs only when the answer
   needs them: at most the CTF/curate job for data quality and the one refinement before it for a comparison; never
   walk the whole chain. Never guess job numbers or numbers.
2. **Facts**: microscope and camera (`cryoem_microscope`, `cryoem_camera`), pixel size and dose. Box, pixel, field of
   view and Nyquist of a map or extraction: as the job results give them (map box and pixel, particle pixel, the
   input particles' job); never recompute them, and say which job each comes from. Judge each result
   against what that microscope and camera can give (the expected resolution for the voltage, Nyquist from the
   pixel size). A resolution beyond Nyquist, or far better than the instrument usually gives, is a warning sign. Use the
   resolution words and the usual numbers for a test sample (apoferritin) in `processing-rules.md`; compare numbers only from the same records.
3. **Judge** with the data-quality and refinement rules in the cryosparc-parameters skill's `processing-rules.md`
   (read_skill_file with skill cryosparc-parameters) and, when unsure, `cryoem_search` (for example "cFAR low preferred
   orientation", "FSC dip corrected mask too tight").
   High symmetry (for example apoferritin, O): cFAR is computed on the symmetrised map; orientation is not the limit there (see
   `processing-rules.md`, Orientation and Apoferritin): the Verdict and the next steps never name orientation as a limit
   for it either. Give the usual next steps for such a sample from that file, in its order.
4. **Answer** in this order:
   - **Verdict** in one line (good / usable with caveats / poor), with the numbers that decide it and their job numbers;
   - **What each number means** briefly (GSFSC 0.143 resolution; gap between loose and tight mask FSC; a dip in the
     corrected curve; the orientation diagnostics; CTF fit spread; motion; ice);
   - **Next job**: one concrete next step with its main parameters (if the person asked to run it, queue it: approved job
     types only); if the data are the problem, say what to change at the microscope next time;
   - **Sources**: the guide or forum pages used, as links.
5. Numbers that no tool returned are "not available"; never estimate them.
6. **Words**: judge the job the person named; never call two refinements "equivalent". Comparing resolutions, a smaller
   number in A is better (3.15 A is better than 3.20 A). The box against the particle is "box / diameter" (600 px x
   0.4 A = 240 A for a 120 A particle: the box is 2.0 x the diameter), never "oversampling". Internal tool and file
   names (cryosparc_..., cryoem_..., processing-rules.md) never appear in the answer.
7. **Speed**: one `cryoem_search` (two at most), one read of `processing-rules.md`.
8. **Next job**: for the job the person named (J52 asked: "particles and volume from J52", never "J52 or J51");
   never paste a generic pipeline from a page. Name it in one sentence (they can say "run it"); call cryosparc_job_plan in an assessment only when the person asked to run it.
   No question at the end, no offer. Sources only about the job's own topic (a gold-foil grid thread is no source for
   a refinement's next step).
