# Rules of thumb for cryoSPARC parameters (check unusual cases with cryoem_search)

## Terms (use them exactly)
- cFAR: conical FSC area ratio, from cryoSPARC's orientation diagnostics; about 1 isotropic, below 0.5 suggests
  preferred orientation, below 0.1 severe.
- Curate Exposures selects micrographs (exposures), never particles; particle numbers come from extraction, Select 2D
  and the refinements.
- Local CTF Refinement refines per-particle defocus; Global CTF Refinement refines per-group beam tilt, trefoil,
  spherical aberration, tetrafoil and anisotropic magnification. Neither corrects motion (that is Reference Based
  Motion Correction).
- Expected resolution: use the dataset's own voltage (from cryoem_microscope), not another microscope's.
- Name only sources you read in this answer (a tool, a skill file or a page cryoem_search returned); never "the guide
  says" or "the standard recommendation" without such a page.

## Resolution words
- A resolution is always a larger number than Nyquist: say "within the Nyquist limit (1.15 A)" or "coarser than Nyquist",
  never "below Nyquist". A smaller number in A is a better (higher) resolution.
- Comparing with a range: a larger number is worse. 2.58 A against "1.7 to 2.5 A" is just outside the range, on the worse
  side (not "at the lower end"); 2.0 A is inside it; 1.6 A is better than usual.
- What apoferritin usually reaches (a very good test sample; most proteins do worse): 300 kV about 1.2 to 2 A,
  200 kV about 1.7 to 2.5 A, 100 kV about 2.5 to 3.5 A.

## Pixel size
- Nyquist (2 x pixel) is the best resolution the pixel allows; maps reach about 1.2 to 1.5 x Nyquist at best. A Fourier
  crop makes the pixel larger (coarser).
- Use the pixel size of the Import Movies job. EER with upsampling 2: the micrographs' pixel is half the movie pixel.
- Nyquist = 2 x pixel size. The final pixel (after Fourier crop) must give a Nyquist well below the resolution hoped
  for: aim for a final pixel of about 1/3 of the target resolution (3 A target -> about 1 A/px or less).

## Particle diameter and picking
- Blob picker: min and max diameter about 0.8x to 1.2x of the particle's real longest dimension (from the person,
  the literature or a PDB entry). For an elongated particle, min = short axis, max = long axis.
- Template picker: particle diameter about the longest dimension; templates from good 2D classes.
- Inspect Picks: keep the default thresholds first; raise the NCC score and adjust the power window only after looking
  at the picks in cryoSPARC. Too many picks on ice or carbon edges: raise the thresholds; few picks: lower them.

## Box and Fourier crop (Extract From Micrographs)
- Box (px) = about 1.5 to 2 x the longest particle dimension / micrograph pixel size, rounded to an even number; up to
  2.5x for high resolution at high defocus (CTF delocalisation) or a flexible particle. The box's field of view is
  box x micrograph pixel (A).
- Fourier crop does NOT cut the particle: the field of view stays the same (box x pixel); only the pixel grows.
  New pixel = box x micrograph pixel / crop. Nyquist = 2 x new pixel. Choose crop = box x pixel / new pixel wanted,
  rounded to an even number smaller than the box.
- New pixel wanted: for picking checks, 2D and ab initio about 1 to 2 A/px (fast, low memory); for the final refinement
  no crop, or a pixel below 1/3 of the resolution hoped for (2.5 A -> 0.8 A/px or smaller).
- P67 W2 (apoferritin 120 A; movies 0.574 A entered with EER upsampling 2, so movies and micrographs are 0.287 A/px, as
  Patch Motion J85's output says): the 2.58 A map came from Extract J108, box 800 px (229.6 A) Fourier-cropped to 400 px,
  particles 0.574 A/px (the job's output), Nyquist 1.148 A; the refinements' maps are 400 px at 0.574 A.
- Never compute these values yourself: `cryoem_box_plan` computes the box, crop, pixel, field of view and Nyquist from
  the job's real values; copy its numbers. The real pixel of an existing job is the one its output records.
- A box over about 1024 px needs a lot of GPU memory: crop, or check the GPU first.

## 2D classification
- Number of classes: about 50 to 200; roughly one class per 1,000 to 3,000 particles in early rounds (so 100 to 150 for
  300k particles), fewer for a clean dataset. More classes split views better but each must keep enough particles.
- Circular mask diameter: about 1.1 to 1.2 x the particle diameter.
- Junk classes: few particles, blurry, off-centre, ice or carbon. Remove them with Select 2D; never choose classes for
  the person.

## Ab initio and heterogeneous refinement
- Ab initio: 1 class for a clean single species; 3 to 6 classes to separate junk and states. Symmetry C1 at this stage.
- Heterogeneous refinement: the good volume plus 1 to 3 decoy (junk) volumes to clean particles.

## Refinement, symmetry and masks
- Non-uniform refinement is the usual first choice; homogeneous for very small or very rigid particles.
- Symmetry only when known (octahedral O for apoferritin; check the literature). A wrong symmetry gives a falsely good
  resolution: compare with C1.
- Dynamic (automatic) mask by default; a custom mask only with care: too tight gives a falsely high FSC (look for a dip
  in the corrected FSC).
- Per-particle defocus and global CTF refinement (tilt, trefoil; anisotropic magnification for high resolution) after a
  first good map.

## B-factor (Guinier, from the refinement)
- cryoSPARC gives it as a negative number (-92 A^2). Compare its size: a larger size means the signal falls faster with
  resolution (more motion, worse ice, flexibility, or a worse microscope/camera), not over-sharpening. It is used to
  sharpen the map. Typical sizes: about 50 to 100 A^2 for a good rigid sample at 300 kV; larger at 100 to 200 kV.

## Orientation (refinement)
- cFAR (cryoSPARC 5): about 1 is isotropic; below about 0.5 suggests a preferred orientation (anisotropic map,
  streaks in one direction). Check the guide (cryoem_search "cFAR"). Fixes: orientation rebalancing of the particles,
  more views from re-picking, or at the microscope a tilted collection or another grid type.
- A gap of more than about 0.5 A between the loose and the tight-mask FSC, or a dip in the corrected curve, points to
  the mask.

## Cameras and movie formats
- EER movies are written only by Thermo Fisher Falcon cameras (Falcon 4, 4i, C); never by a Gatan camera. Falcons also
  write TIFF and MRC, so a TIFF or MRC file does not tell the camera. The camera of a dataset: `cryoem_camera`.

## Statistics from cryoSPARC's records
- The exposure statistics (CTF fit, defocus, astigmatism, ice) come from histograms: the quantiles are approximate.
- Total motion is not usable for EER movies (the record is wrong there): say so instead of judging motion.

## Data quality (what is usual, not a rule)
- Total dose about 40 to 60 e/A^2 for single particles.
- Defocus range about 0.5 to 2.5 um underfocus; a wider spread is fine, a single value is not.
- CTF fit resolution: most micrographs better than 4 to 6 A; a curate cut-off near 5 to 7 A is common.
- Ice: thick ice gives poor CTF fits and low contrast; relative ice thickness well above the dataset median is suspect.
- Total motion: early frames move most; very large motion over a whole session points to stage drift or charging.
