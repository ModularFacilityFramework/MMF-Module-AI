---
name: cryosparc-job-2d-classification
description: How to set up, judge and rerun cryoSPARC 2D Classification (sorting extracted particles into class averages to remove junk and see views).
when: Load when a user plans, reviews or troubleshoots a 2D Classification job, or asks which 2D parameter to change.
examples:
  - My 2D classes are blurry and streaky, what should I change?
  - How many 2D classes should I ask for with 800k particles?
  - Why are my class averages off-centre or showing two particles?
  - Should I switch off Force max over poses/shifts for my small protein?
---
# 2D Classification
## Goal
Group extracted particles by in-plane view so obvious junk can be dropped (Select 2D Classes) and the data can be looked at quickly. 2D poses are not reused by later 3D jobs, so 2D is only for curation, templates and a first look.
## Inputs and outputs
- In: extracted particles with CTF (a `blob` field). Picks only -> error `particles.blob`: run Extract from Micrographs first. Fourier-crop to about 2 A/pixel for speed.
- Out: Particles (class + 2D pose), 2D class averages, Rejected particles (duplicates, if `Remove duplicate particles` is on), plots.
## What a good result looks like
- Class tiles show count, FRC 0.5 resolution and median ESS. Good classes: clear protein features, centred, one particle, flat background, better FRC resolution and lower ESS than junk (poor FRC means many junk particles). FRC cannot beat `Maximum resolution (A)` (default 6 A).
- Effective number of assigned classes (ESS) falls towards 1 and Probability of best class moves towards 1.0 as it converges; event-log quartiles show the same.
- Noise model: current sigma, current noise and initial sigma curves; rising noise at high frequency is normal (dose weighting).
- Many distinct views, not one view repeated.
## What to expect
- Run time roughly linear in `Number of 2D classes`; also scales with box size and particle count (final full iteration uses all particles).
- Online-EM sees batch x classes x iterations particles. Force max off: about 5-6x slower in one guide example; 60x on a hard small target.
- High ESS late on can just mean similar-looking classes (harmless).
## Poor result -> what to change
- Blurry/streaky/noisy classes -> `Force max over poses/shifts` off; `Number of online-EM iterations` 20 -> 40 (up to 80); `Batchsize per class` 100 -> 200-500. More data per update; all slower. Check pixel size and CTF inputs too (forum).
- All classes the same view / rare views fade by the end -> raise `Initial classification uncertainty factor` (ICUF, 2 -> 3-10) for more diverse good classes; more iterations and batch size. Forum: rare views that appear early then vanish may be absorbed by noise-model annealing; set `Iteration to start annealing sigma` above the total iteration count to switch it off.
- Too many junk classes mixed with good / junk hiding in good classes -> more classes; lower ICUF (1) so classes lock in early and junk gets its own classes (guide GPCR study); reduce `Maximum alignment res (A)` (e.g. 12-15 A) to stop high-contrast junk being pulled into good classes (forum).
- Off-centre classes or two particles per class (crowded grids) -> set `Circular mask diameter (A)` slightly larger than the particle (examples: 100 A particle -> 150 A; 120 A particle -> 200 A, outer 240 A); keep `Re-center 2D classes` on. Rings/cages/tubes: turn on `Re-center mask binary` and tune `Re-center mask threshold` (default 0.2).
- Small or low-contrast particles -> Force max off plus more iterations and batch; consider skipping 2D and curating in 3D (Ab-Initio + Heterogeneous Refinement).
- Large datasets -> `Number of final full iterations` 1 is usually enough (forum users add 3-5); Fourier-crop the stack (3-4 Å/px, forum 12460).
- Preferred orientation -> do not reject blurry minor views; curate in 3D; check with Orientation Diagnostics (cFAR).
- Number of classes -> by particle count (default 50 is for small sets; too few: junk shares good classes; too many: weak
  and slow): under 50k about 1,000 per class, 20-50 (forum 6501);
  100k-1M 100-200 (guide); 2-3M 150-200 (forum 14038); 4-6M 300-400 (forum 12460); never over 400 (forum 14038: slow above
  400).
- Big sets (1M+) -> batch per class 200-400 (forum 12460; guide 200-500), 40 online-EM iterations
  (guide); each iteration sees classes x batch particles (forum 6501).
- Tune on a random subset (a few percent, forum 12460), then the full set once with its own class count.
- 1-2 rounds of 2D, then 3D (forum 14038); few distinct classes may mean few views (cryoEM 101, ch. 5).
- Maximum resolution -> leave at default; lower only for spiky overfitting; never higher (fine detail belongs to 3D). Micelles/neighbours: `Minimum alignment res (A)` 40-60 A.
- Spiky/streaky artefacts after `Enforce non-negativity` or `Use clamp-solvent to solve 2D classes` -> switch them off (guide: not recommended).
## Iterating 2D
1. Stage 1 (remove junk): classes by particle count, ICUF about 1-2, max resolution 12 A on a downsampled stack. In Select 2D reject only clearly bad classes; keep anything that may hold the particle.
2. Stage 2 (find good particles): on the kept particles, fewer classes (50-100), ICUF 2-4, `Circular mask diameter (A)` just above the particle, recentring on; for hard particles Force max off with 40 iterations and batch 200.
3. Rerun improved if: a larger share of particles is in good classes, the best classes reach better FRC resolution, class ESS is lower, and more distinct views appear.
4. Stop when a rerun no longer moves junk out (bad classes nearly empty, share of good stable), or when good views start to be lost. The guide warns that repeated 2D can drop rare views and suggests one round, then 3D curation.
## In the AI's own runs
The AI's runs (skill cryosparc-picking-2d) follow the two stages above: stage A many classes, junk removed, faint particle
classes kept; stage B fewer classes, uncertainty 3, recentring, mask just above the particle. Each change is one group of the
settings above, chosen for what the classes show, and kept only when it gains significantly.
## Traps
- Never sort junk with too few classes; there is no special junk class.
- A mask near or above the box size gave empty classes (old bug, forum).
- `Do orientation alignment` off turns `Re-center 2D classes` off and forces Force max on.
- Turning `Do CTF correction` off stays in the particle metadata downstream.
## Sources
- https://guide.cryosparc.com/processing-data/all-job-types-in-cryosparc/particle-curation/job-2d-classification
- https://guide.cryosparc.com/processing-data/tutorials-and-case-studies/tutorial-common-cryosparc-plots
- https://guide.cryosparc.com/processing-data/tutorials-and-case-studies/case-study-dktx-bound-trpv1-empiar-10059
- https://guide.cryosparc.com/processing-data/tutorials-and-case-studies/case-study-end-to-end-processing-of-an-inactive-gpcr-empiar-10668
- https://guide.cryosparc.com/processing-data/get-started-with-cryosparc-introductory-tutorial
- https://discuss.cryosparc.com/t/advice-on-number-of-classes/14038
- https://discuss.cryosparc.com/t/pixelated-2d-classes/12460
- https://discuss.cryosparc.com/t/questions-about-appropriate-batchsize/6501
- https://cryoem101.org/chapter-5/
- https://discuss.cryosparc.com/t/limiting-the-number-of-particles-per-2d-class/2944
- https://discuss.cryosparc.com/t/live-vs-normal-cryosparc-2d-classes/10559
- https://discuss.cryosparc.com/t/removing-graphene-oxide-edges-from-good-particles/14245
- https://discuss.cryosparc.com/t/2d-classification-parameters-help/2779
- https://discuss.cryosparc.com/t/featureless-2d-classification/11242
- https://discuss.cryosparc.com/t/empty-featureless-classes-in-2d-classification/11144
- https://discuss.cryosparc.com/t/recenter-2d-class-optimal-for-ring-like-or-cage-like-particles/11223
- https://discuss.cryosparc.com/t/2d-has-nothing-in-the-classes/3637
- https://discuss.cryosparc.com/t/cloned-jobs-failed-after-upgrade-to-2-11/3470
