---
name: cryosparc-read-workspace
description: Reads a cryoSPARC project and one of its workspaces in one go - where the project is (owner, folder, datasets), what was done in the workspace (the chain of jobs from import to the best map), the numbers that matter at each step, and which job outputs are still on disk.
command: workspace
when: The person asks where a cryoSPARC project is, who owns it, which data it holds, or what was done in a workspace - the jobs, how many exposures, picks and particles, the best map and its resolution, orientation problems, or which jobs can still be used as inputs.
examples:
  - /workspace P12 W3
  - Where is P12 and what was done in W3?
  - Summarise workspace W3 of P12
  - Which jobs of P12 W3 still have their files?
  - What is the best map in P12 W3?
---
# Read a cryoSPARC workspace

## Steps
1. **One call first**: `cryosparc_project_summary` with the project (and the workspace, when one is named). It gives the
   project (owner, folder, datasets with their movie counts) and, for the workspace, every job: type, status, inputs,
   settings changed from the default, counts, resolutions, cFAR, Nyquist and whether its outputs are still on disk.
   Read single jobs (`cryosparc_job_details`, `cryosparc_job_results`) only for a question this summary does not answer.
   No workspace named: read the one with the most recent jobs (or the one the question is about), say which you read and list the others; do not ask.
2. **Follow the chain** from the inputs, not from the job numbers: Import -> Motion correction -> CTF -> Curate ->
   Picking -> Extract -> 2D -> Select 2D -> Ab initio -> Refinement(s) -> Local resolution. Several branches are common
   (two pickers, re-extractions, several refinements): the branch that leads to the best map is the summary's "Best map's
   own chain" line, traced back from that job through its inputs; use it as given, never attach the best map to a
   branch by job numbers or guesswork. Mention the other branches in one line. A failed or killed job is not part of the chain; say so only if it explains a gap.
3. **Numbers that matter**, each with the job it comes from:
   - exposures imported, then accepted after curation;
   - particles picked, extracted, and kept after 2D selection (and the share kept);
   - the final particle set: the summary's "Particles" line names it (the largest refinement after the last 2D
     selection), with the particles of the best map; give both;
   - the best map: the refinement with the best GSFSC at 0.143, loose (or corrected) mask; also give the no-mask value;
     a large gap between them means the mask carries the resolution. A loose-mask FSC that never drops below 0.143
     (up to Nyquist) gives no resolution: never call that map the best; say the pixel size limits it or the mask
     inflates the FSC, and give its no-mask value;
   - Nyquist (2 x the pixel size of the map): a resolution close to it means the pixel limits the map (re-extract with
     less Fourier crop); far from it, the data or the particles limit it;
   - cFAR: about 1 is isotropic; below about 0.5 suggests preferred orientation (the lower, the stronger). For high
     symmetry (for example O, I) it is measured on the symmetrised map and is rarely the limit.
   Numbers the summary does not give are "not recorded"; never estimate or recompute them.
4. **Files still on disk**: a job whose outputs are gone (cleared or deleted) keeps its record and its numbers, but it
   cannot be an input to a new job until it is run again (cryoSPARC can re-run it from its own inputs, if those are
   still present). A job with its outputs present can be used directly. Say which jobs of the main chain are usable
   as starting points. A job is "cleared" only when the summary says CLEARED: its own record shows it ran (a date, a
   completion or outputs it had) and its results are gone. For a job the summary marks NO RECORD THAT IT COMPLETED,
   say exactly that (it may never have run, or failed and been cleared): never "never run", never "cleared". One whose run is not recorded: say only
   that it has no results. Never call a job cleared from its status ("building") or from later jobs built from it. "Passthrough files gone" means
   the job's own outputs are there but the fields it carried over from its inputs are not: say so when that job is a
   proposed starting point, as cryoSPARC may lack those fields. Say also that a cleared early job (import, motion) means later jobs must be rebuilt from the movies if
   their own outputs go too.
5. **Answer** in this order, short:
   - **Where**: project, its MFF project (number and title), MFF owner (say when it is only proposed, and whether the
     classification is validated), folder (as the summary gives it), datasets (name and movies);
   - **What was done**: the main chain in one or two lines with the counts (exposures -> picks -> particles -> final
     particle set);
   - **Best map**: job, resolution (loose and no mask), Nyquist, cFAR and what it says;
   - **Problems**: orientation, a resolution stuck at Nyquist, few particles kept, failed jobs that matter;
   - **Files**: name the jobs that are cleared or whose outputs are gone, then copy the summary's "Best map's chain,
     files" list of the jobs usable as inputs, job by job. Never describe present jobs as a range ("J6 to J123"), as
     "everything else" or as "the whole chain": gone jobs fall inside such ranges.
   No question and no offer at the end. Never plan a job here unless the person asked to run one.

## Rules
- Only what the tools return: no guessed job numbers, owners, folders or counts. Comparing resolutions, a smaller number
  in A is better.
- Internal tool names never appear in the answer, nor remarks about the tool output (its length, a cut, what you
  will read next).
- The person sees only projects shared with them; a project the tool does not return is "not found or not shared with
  you", never a guess about whether it exists.
