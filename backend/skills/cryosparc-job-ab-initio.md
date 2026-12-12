---
name: cryosparc-job-ab-initio
description: How to set up, read and fix a cryoSPARC Ab-Initio Reconstruction job (first 3D volumes and 3D clean-up from particles alone).
when: Load when a user asks about an Ab-Initio Reconstruction job, its classes or volumes, or a first 3D model that looks wrong.
examples:
  - "How many classes should I use in ab-initio?"
  - "My ab-initio volume is a flat disc. What went wrong?"
  - "Ab-initio put all my top views in their own class. Is that junk?"
  - "Can I trust the resolution ab-initio reports?"
---
# Ab-Initio Reconstruction

## Goal
Build one or more 3D volumes straight from particle images, with no starting model and no prior poses. Used to (1) get starting volumes for later refinements and (2) clean a particle stack in 3D by letting junk fall into its own classes. It is not a high-resolution job.

## Inputs and outputs
- Input: particles only (with CTF).
- Outputs: one volume plus particle set per class; with one class, an extra set of the particles that were not used; from v4.5 an "All volumes" group (handy to feed every volume into Heterogeneous Refinement).
- Particle selection: with "Number of particles to use" left blank, a one-class run uses a subset and a multi-class run uses all particles. If a number is given, the first N particles of the stack are used (not a random pick).

## What a good result looks like
- One class resembles the expected shape and size; the others are featureless blobs (junk catchers) or clearly different species/states.
- Volumes do not need to be interpretable in detail; they only need to be good enough to seed refinement.
- The "Class distribution history" plot (v5.1+) settles: band widths stop changing in the final iterations.
- ESS and "probability of best class": most particles near ESS 1 and best-class probability near 1 means confident assignment. Many particles with high ESS means classes overlap, are duplicates, or the data are poor.
- The reported resolution is not a real resolution estimate: there are no gold-standard half sets. Judge by shape only.

## What to expect
- Run time grows with particles used, number of classes, "Maximum resolution (A)" (finer = bigger internal box) and minibatch sizes. Large multi-class runs on big stacks are the slow case.
- The job runs in three phases: initial iterations with fixed settings, intermediate iterations where learning rate, resolution and noise model anneal towards values set by the data (their number is decided by the job), then final iterations. Volumes look noisy early on; that is normal.
- Class sizes can swing a lot in early iterations; this is normal unless it continues to the end.

## Poor result -> what to change
- Only one sensible class and junk mixed into it -> "Number of classes" (the guide's name; forum posts show "Number of Ab-Initio classes"; internal key abinit_K) -> up (add a few junk classes) -> extra classes absorb junk. Run several jobs with different class counts and compare.
- Too many classes that look the same -> "Number of classes" -> down -> duplicates split good particles.
- Similar states not separating -> "Class similarity" -> up -> particles start shared between classes and separate later, which helps split similar particle types.
- Small or membrane protein, or high symmetry, too blobby -> "Maximum resolution (A)" -> finer (smaller number), and "Initial resolution (A)" with it -> more detail to align on. Watch for overfitting.
- Small, noisy or highly symmetric particle fails to converge -> "Initial minibatch size" / "Final minibatch size" -> up -> more particles per step; slower and more memory.
- Clearly symmetric particle gives flattened disc-like volumes -> "Symmetry" -> set the point group (often needed for T, O, I) -> but only with other evidence for that symmetry.
- Noise at the box edge or neighbours in the box -> "Volume window mode" (v5.0+; Spherical default, Cylindrical for helical) and "Window diameter inner (A)" / "Window diameter outer (A)" -> tighten -> focuses on the particle. Before v5 the switch was "Window structures in real space".
- Strong preferred orientation causes failure -> run Rebalance 2D Classes first, then ab-initio.
- Job crashes with a non-finite noise estimate when 3+ classes are used -> a forum staff suggestion (not confirmed as a general fix) was "Noise model (white, symmetric or coloured)" -> white. Treat as a last resort and report to staff.

## Traps
- Imposing symmetry too early: keep C1 unless the volumes are flattened and the symmetry is supported; wrong symmetry gives a convincing but false map.
- Overfitting: no half sets and no explicit regularisation, so a fine "Maximum resolution (A)" can build noise into the map. For a high-resolution first map use Homogeneous Ab-Initio Refinement (BETA) or a proper refinement instead.
- A class made only of one view (e.g. top views) can be good particles, not junk. Check the good class is not missing those views before discarding.
- Assignments are noisy because only low-resolution data are used: follow with Heterogeneous Refinement on all particles (include the "unused" output) before throwing particles away.
- "Number of particles to use" takes the first N of the stack, not a random sample; leave it blank when the classes feed later steps.

## Sources
- https://guide.cryosparc.com/processing-data/all-job-types-in-cryosparc/3d-reconstruction/job-ab-initio-reconstruction
- https://guide.cryosparc.com/processing-data/tutorials-and-case-studies/tutorial-common-cryosparc-plots
- https://guide.cryosparc.com/processing-data/tutorials-and-case-studies/case-study-dktx-bound-trpv1-empiar-10059
- https://discuss.cryosparc.com/t/what-are-the-initial-and-final-iterations-in-ab-initio/16761
- https://discuss.cryosparc.com/t/small-membrane-proteins-2d-classification-and-ab-initio-reconstruction/4417
- https://discuss.cryosparc.com/t/ab-initio-failure/14338 (shows the internal key abinit_K for the number of classes)
- https://discuss.cryosparc.com/t/ab-initio-reconstruction-guide-page-update/13391
