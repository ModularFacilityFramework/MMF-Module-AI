---
name: cryosparc-job-curate-exposures
description: cryoSPARC Manually Curate Exposures keeps or rejects micrographs by thresholds on motion, CTF, ice and junk statistics, interactively or with automatic thresholds; helps choose sensible cut-offs and read the plots.
when: Load when a user asks which micrographs to throw away, how to set thresholds (CTF fit, motion, ice thickness, defocus, astigmatism, % junk), or how to run curation without the interactive step.
examples:
  - "What CTF fit cut-off should I use?"
  - "How do I remove micrographs with thick ice or lots of carbon?"
  - "Can curation run on its own without me clicking Done?"
  - "I lose 80% of my micrographs at 5 Å. Is that normal?"
---
# Manually Curate Exposures

## Goal
Remove bad micrographs early (broken or thick ice, carbon edges, large motion, poor CTF fits, mostly junk) so picking, extraction and classification are faster and cleaner. Good cut-offs depend on the dataset, so look at the distributions before choosing.

## Inputs and outputs
- In: exposures (usually "Micrographs processed" from Patch CTF; can also come after the Junk Detector, picking or Local Motion Correction). Particles are optional.
- Out: "accepted" and "rejected" groups. Connected particles are split by the same thresholds (staff answer): a way to drop particles from bad micrographs later.
- Next: picking, or 2D classification of particles from kept micrographs.

How the job runs:
- Interactive: the job waits in the browser. Tabs "Thresholds" (default), "Individual" and "Micrograph". Histograms and a configurable scatter plot of any attribute; drag a box or use sliders/inputs, then "Select Thresholds" ("Clear thresholds" undoes). Selections add up; rejected exposures show red. Card view shows thumbnails; the R key toggles one exposure, arrow keys move. "Individual" shows "Global Motion Trajectory", "Local Motion Trajectory", "2D CTF" and "1D CTF". Click "Done" to write outputs; until then the job stays waiting.
- Automatic: fill one or more parameters in the "Auto Thresholds" section with a range written min,max (example: CTF fit resolution 0,4). The job then skips the interactive step. A threshold on an attribute the input lacks is skipped. Leave all of them blank to curate by hand.

## What a good result looks like
Attributes (titles as cryoSPARC shows them): "CTF fit resolution (A)", "Average defocus (A)", "Astigmatism (A)", "Defocus Range", "Defocus Tilt Angle (degrees)", "Relative Ice Thickness", "Total full-frame motion distance (pixels)", "Full-frame motion curvature", "Total local motion distance (pixels)" (after local motion), and "% Junk" after the Junk Detector.
- CTF fit resolution: guide case studies used 6 Å (removed 4 micrographs) and 3 Å (removed about 10% of a clean set, most fits better than 3.5 Å). A clean dataset should lose only a modest share.
- Motion, ice thickness: no official numbers; set them only if the data vary, by cutting the tail of the distribution.
- Check defocus and astigmatism for outliers; look at some kept and rejected thumbnails.
- Smaller datasets: curate more gently; larger ones can afford to be stricter.

## What to expect
- Fast; plots stay responsive past 50,000 exposures (v4.7). Auto mode finishes on its own.

## Poor result -> what to change
- Too many rejected at a CTF cut-off -> raise the "CTF fit resolution" upper bound, but first ask why: forum cases traced mass failure to wrong import values (spherical aberration, gain reference) or thick ice. Fix upstream rather than accept the loss.
- Thick-ice micrographs remain -> threshold "Relative Ice Thickness" at the upper tail of this dataset.
- Carbon or contamination remains -> run the Micrograph Junk Detector first, then threshold "% Junk".
- Erratic drift -> threshold "Total full-frame motion distance (pixels)" at the upper tail.
- Need repeatable curation (or Live-like automation) -> use "Auto Thresholds" ranges instead of clicking.
- Forgot the cut-off used -> no UI for it; staff suggest reading the min and max of a field (ctf/ctf_fit_to_A, ctf_stats/ice_thickness_rel) in the accepted output with command-line tools.

## Traps
- "Average defocus (A)" is the estimate, not the nominal value set at the microscope.
- Particle counts alone mislead: many picks can be junk. Look at the images.
- Ice thickness is relative and setup-dependent; do not reuse a cut-off from another dataset. Some samples need thicker ice.
- The central thin-ice circle seen in many micrographs is not a reason to reject.
- A job left without "Done" holds the pipeline; check for waiting interactive jobs.
- Very large exposure sets with particles can run out of memory; split them with Exposure Sets Tool.

## Sources
- https://guide.cryosparc.com/application-guide-v4.0+/interactive-jobs
- https://guide.cryosparc.com/processing-data/all-job-types-in-cryosparc/exposure-curation/interactive-job-manually-curate-exposures
- https://guide.cryosparc.com/processing-data/all-job-types-in-cryosparc/exposure-curation
- https://guide.cryosparc.com/processing-data/tutorials-and-case-studies/case-study-dktx-bound-trpv1-empiar-10059
- https://guide.cryosparc.com/processing-data/tutorials-and-case-studies/case-study-end-to-end-processing-of-an-inactive-gpcr-empiar-10668
- https://guide.cryosparc.com/processing-data/all-job-types-in-cryosparc/exposure-curation/job-micrograph-junk-detector-beta
- https://cryosparc.com/updates/v4.7.0
- https://discuss.cryosparc.com/t/error-could-not-load-dataset-from-file/14695
- https://discuss.cryosparc.com/t/discrete-ctf-fit-resolution-jumps/5303
- https://discuss.cryosparc.com/t/critique-of-table-about-exposure-curation-criteria/17674
- https://discuss.cryosparc.com/t/how-to-remove-particles-obtained-from-images-with-high-ctf-fit-value-from-final-dataset/15507
- https://discuss.cryosparc.com/t/how-to-view-parameters-for-accepted-micrographs-in-manually-curate-exposures/6449
