---
name: cryosparc-job-select-2d
description: How to choose classes in cryoSPARC Select 2D Classes, using class images, particle count, FRC resolution and ECA, for curation or for templates.
when: Load when a user is selecting 2D classes, asks which classes to keep, or wants to automate class selection.
examples:
  - Which 2D classes should I keep?
  - Should I keep blurry classes that look like my protein?
  - What does ECA mean in Select 2D?
  - Can I select classes automatically with thresholds?
---
# Select 2D Classes
## Goal
Keep or discard whole classes of particles from a 2D Classification job, using the much better signal of class averages. Two different aims:
- Curation (particles go on): reject only clearly bad classes, keep anything that could hold good particles.
- Templates (only images go on, to Template Picker): keep a few clean, centred classes covering distinct views; in-plane rotations of one view are not needed.
## Inputs and outputs
- In: particles and 2D class averages from the same 2D Classification job.
- Out: Particles selected, Templates selected, Particles excluded, Templates excluded. Particles are unchanged; only a subset is marked. No disk space is freed (use Restack Particles for that).
## What a good result looks like
- Each tile shows particle count, FRC resolution (0.5 threshold) and ECA (Effective Classes Assigned = median particle ESS in that class; higher = less certain assignments).
- Good class: one whole particle, centred, clear features, sensible count, better FRC than junk, lower ECA.
- Report the selected share of particles: guide case-study examples kept roughly 40-55% of a raw blob or template-picked stack; this varies a lot with sample and picking.
## What to expect
- Interactive: the job waits for you; click Done to write outputs.
- Sort by count, resolution or ECA; right-click a class to select all classes better or worse than it; Select All, Select None, Invert help with many classes.
- Auto Thresholds (`Classes where resolution better than`, `Classes where particle count higher than`) skip the interactive step; both set means both must be met (AND).
## Poor result -> what to change
- Unsure if a blurry class is junk or a rare view -> by hand you may keep it and sort it out in 3D (Heterogeneous Refinement with good and junk volumes); the AI's own selection drops blurred classes (the user's rule).
- Very few classes look good, or nearly all classes look alike on a first round (junk hidden in them) -> do not select; rerun 2D with more classes and better settings (see the 2D skill) or move to 3D curation. The AI's runs do this by themselves.
- Off-centre classes with the particle in them -> by hand you may keep them for curation (3D re-centres); the AI drops them; avoid for templates.
- Classes with two particles or partial particles -> avoid for templates; may keep for curation if a particle is there.
- Same target, many datasets -> Reference Based Auto Select 2D (v4.5+), with thresholds learnt on a first dataset.
## Traps
- Keeping only the prettiest classes biases views and can cause preferred orientation in the map.
- Thresholds on count alone may drop rare views (small classes).
- Particles and class averages must come from the same 2D job.
- Select 2D may show classes in a different order from the 2D job's final plot (forum, v5); match classes by image, not position.
## Sources
- https://guide.cryosparc.com/processing-data/all-job-types-in-cryosparc/particle-curation/interactive-job-select-2d-classes
- https://guide.cryosparc.com/application-guide/interactive-jobs
- https://guide.cryosparc.com/processing-data/get-started-with-cryosparc-introductory-tutorial
- https://guide.cryosparc.com/processing-data/tutorials-and-case-studies/case-study-dktx-bound-trpv1-empiar-10059
- https://guide.cryosparc.com/processing-data/all-job-types-in-cryosparc/particle-curation/job-2d-classification
- https://discuss.cryosparc.com/t/retain-class2d-sorting-method-in-select-2d/24503
