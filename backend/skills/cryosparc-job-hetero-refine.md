---
name: cryosparc-job-hetero-refine
description: How to set up, read and fix a cryoSPARC Heterogeneous Refinement job (3D classification against several starting volumes, including junk clean-up with decoy classes).
when: Load when a user asks about Heterogeneous Refinement, sorting particles in 3D, decoy or junk classes, or why a hetero refine class stops at a fixed resolution.
examples:
  - "How do I use heterogeneous refinement to remove junk particles?"
  - "Why does my hetero refine map stop at about 9 A?"
  - "One class got almost all the particles. Is that good?"
  - "Can I use the resolution from heterogeneous refinement in my paper?"
---
# Heterogeneous Refinement

## Goal
Classify particles among n starting volumes while refining each volume. Used to (1) remove junk particles in 3D, often with "decoy" junk volumes, and (2) separate states or compositions that look alike at low resolution. It classifies; it is not the final high-resolution refinement.

## Inputs and outputs
- Inputs: "Initial models" (n volumes, usually all volumes from Ab-Initio Reconstruction) and "Particles". Feed all particles, including the "unused" output of a one-class ab-initio, so every particle is classified.
- Volumes must be on cryoSPARC's grey scale; ab-initio outputs are. Volumes from elsewhere may not work.
- Outputs: all particles; "All volumes" group (v4.5+); particles and a volume (with half maps) per class; plots per class, including orientation distribution.

## What a good result looks like
- The good class(es) look like the target; the junk classes look featureless. In clean-up rounds, the good class holds most particles; a published case study iterates until about 90% of particles land in the good class, or until different views start splitting into separate classes.
- Class distribution history (v5.1+) is stable at the end; most particles have ESS near 1.
- Each good class's orientation plot covers the views you expect. A class built from one view (e.g. top views only) may be good particles.
- The per-class "resolution" and FSC are a guide only: the job does not keep gold-standard half sets independent, and particles are downsampled by default. Re-refine each chosen class (Homogeneous or Non-Uniform Refinement) before quoting resolution or building a model.

## What to expect
- Run time grows with particle count multiplied by number of classes (every particle is tested against every class), with "Refinement box size (voxels)", and with "Batch size per class". Huge stacks with many classes can take days; refinements of this kind run on one GPU.
- The job runs online-EM iterations until assignments stop changing, then "Number of final full iterations" passes over all particles. Setting that to 1 does not make the job a single iteration.
- Maps stop improving at the Nyquist limit of the refinement box: by default the box is small (a forum user reports 128 voxels), so a map capping at a fixed resolution is expected, not a fault.

## Poor result -> what to change
- Junk remains in the good class -> add decoy volumes (junk or noise volumes from ab-initio) and repeat rounds, taking the good-class particles each time -> decoys pull junk away.
- Two similar states stay mixed -> "Initial resolution (A)" -> finer, with "Refinement box size (voxels)" -> up so Nyquist is beyond that resolution -> the classes can use finer differences. Slower.
- Uneven or rare populations lost, or small/very heterogeneous particles -> "Batch size per class" -> up -> each class sees more particles per step; users report better results, but much longer runs. A staff tip for sorting against good references: set it near the particle count so all particles are seen in the first iteration.
- Map caps at a fixed resolution well below the data -> "Refinement box size (voxels)" -> up -> raises Nyquist; or simply re-refine the class at full size.
- Soft assignments let malformed particles into target-like classes -> "Force hard classification" -> on -> each particle goes fully to its best class; can lower map quality, and staff note turning it off can make classes look more like the target.
- Too slow on a very large stack -> staff suggest a smaller "Batch size per class" (e.g. a few thousand) and an SSD particle cache; or Fourier-crop particles for sorting only, then re-refine each class at full size.
- All classes turn into featureless balls late in the job with "Force hard classification" on and references of different box sizes -> turn hard classification off, or resample all references to the same box size (forum reports; no official fix posted).
- Known symmetry -> "Symmetry" -> set it only when certain; one symmetry applies to every class.
- Edge noise or neighbouring particles -> "Use spherical mask" (v4.5+, on by default), "Spherical mask diameter (A)", "Spherical mask diameter outer (A)" -> tighten around the particle.
- Many states or very large stacks -> consider 3D Classification instead (no starting maps needed, handles many classes) after a consensus refinement.

## Traps
- Decoy classes catch junk but can also catch good particles in rare views: check 2D classes or orientation plots of what you discard.
- Never quote resolution or FSC from this job (see above).
- Input volumes are scaled to the refinement box without regard to their pixel size, so a reference made at a different pixel size comes out the wrong physical size. Staff advice: make the reference match the particles' pixel size first (Volume Tools: crop, then resample) before using it.
- Imposing symmetry before the symmetry is certain blurs or invents features.

## Sources
- https://guide.cryosparc.com/processing-data/all-job-types-in-cryosparc/3d-refinement/job-heterogeneous-refinement
- https://guide.cryosparc.com/processing-data/all-job-types-in-cryosparc/3d-refinement/job-heterogeneous-reconstruction-only
- https://guide.cryosparc.com/processing-data/tutorials-and-case-studies/case-study-dktx-bound-trpv1-empiar-10059
- https://guide.cryosparc.com/processing-data/tutorials-and-case-studies/tutorial-3d-classification
- https://guide.cryosparc.com/processing-data/tutorials-and-case-studies/tutorial-common-cryosparc-plots
- https://discuss.cryosparc.com/t/3d-reference-based-sorting-using-3-helical-volumes/6914
- https://discuss.cryosparc.com/t/heterogeneous-refinement-stops-at-a-fixed-resolution/5031
- https://discuss.cryosparc.com/t/strange-reconstruction-failures-in-heterogeneous-refinement/8802
- https://discuss.cryosparc.com/t/accelerate-heterogeneous-refinement-with-large-numbers-of-particles/11813
- https://discuss.cryosparc.com/t/heterogeneous-refinement-volume-size-mismatching/24208
- https://discuss.cryosparc.com/t/whats-next-after-heterogeneous-refinement/2721
- https://discuss.cryosparc.com/t/questions-about-heterogeneous-refinement-strategy-to-clean-up-particle-stack/13177
