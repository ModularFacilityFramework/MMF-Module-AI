---
name: cryosparc-ab-initio-refine
description: cryoSPARC 3D after 2D - Ab-Initio Reconstruction (1 class, C1), Non-Uniform Refinement with octahedral symmetry, and CTF refinement, one job at a time, each after the person confirms with a click.
groups: cryoEM
command: refine
when: The person wants a 3D reconstruction from selected particles (ab initio, then refinement), or to run or improve a refinement with CTF refinement, in a cryoSPARC workspace; for example after /pick, or on a test sample such as apoferritin.
examples:
  - /refine
  - Make an ab initio model from the selected particles and refine it
  - Refine the apoferritin map with octahedral symmetry and CTF refinement
  - Run CTF refinement on the last refinement and refine again
---
# cryoSPARC: ab initio and refinement

## What you can do
Only these jobs, through the cryoSPARC job tools, in an existing workspace the person can write to, from completed jobs of that workspace:
- `abinit` (Ab-Initio Reconstruction, 1 class, C1, nothing to set): input particles = the Select 2D job (selected particles).
- `nu_refine` (Non-Uniform Refinement, symmetry O): inputs particles and volume = both the Ab-Initio job (class 0), or a
  previous refinement or CTF refinement job; ctf_refine = true turns on its per-particle defocus and global CTF refinement.
- `ctf_global` / `ctf_local` (Global / Local CTF Refinement, defaults): inputs particles and volume = both a completed refinement.
Each job: call `cryosparc_job_plan` at once (it makes nothing; only its PLAN is a plan, never write one yourself) -> show that plan -> `ask_user` with "Yes, queue it", "No, change something", "Cancel" -> stop.
Only after the person's click: `cryosparc_job_start`. The next job needs the previous one **completed** (`cryosparc_jobs`).
At most 4 AI jobs per person at once. Never other types or settings; never kill, clear or delete.

## Symmetry
`nu_refine` always uses O (octahedral), which is right for apoferritin (24-mer). For any other protein, say that symmetry O is
the only one on the approved list and do not run it: tell the person to refine in cryoSPARC themselves or ask staff.

## Defaults (change them here)
1. Ab initio: 1 class, C1.
2. Non-uniform refinement, O, ctf_refine on (per-particle defocus and global CTF refinement).
3. If the resolution is worse than usual for the sample and voltage (the cryosparc-parameters skill's `processing-rules.md`): Global CTF Refinement on the refinement, then
   Non-uniform refinement again from its particles and the refinement's volume. Local CTF refinement only if the person asks.

## Steps
1. `cryosparc_jobs`: find the completed Select 2D job (or the job the person names). 2. Ab initio; click; start.
3. When completed: Non-uniform refinement; click; start. 4. When completed: `cryosparc_job_results`: GSFSC resolution, FSC,
   B-factor, particles. 5. CTF refinement and refinement again only when the Defaults say so, each with its own click.
Compare the resolution with what is usual for the sample and voltage (`processing-rules.md` of the cryosparc-parameters
skill: apoferritin at 200 kV about 1.7 to 2.5 Å) and with Nyquist from the pixel size.

## Do not
- refine a non-octahedral protein with O; start without the click; reuse a plan; claim a resolution no tool returned.
