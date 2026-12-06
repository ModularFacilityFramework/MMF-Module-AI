# Rules of thumb for cryoSPARC parameters (check unusual cases with cryoem_search)

## Pixel size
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
- Box = about 1.5 to 2 x the longest particle dimension / micrograph pixel size, even number; larger (2 to 2.5x) for
  high resolution at high defocus (CTF delocalisation) or a flexible particle.
- Fourier crop for early 2D/3D (faster, less memory): to a box giving about 1.5 to 3 A/px; re-extract or use the full box
  for the final refinement. The crop box must be even and smaller than the box.
- A box over about 1024 px needs a lot of GPU memory: Fourier crop, or check the GPU first.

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

## Statistics from cryoSPARC's records
- The exposure statistics (CTF fit, defocus, astigmatism, ice) come from histograms: the quantiles are approximate.
- Total motion is not usable for EER movies (the record is wrong there): say so instead of judging motion.

## Data quality (what is usual, not a rule)
- Total dose about 40 to 60 e/A^2 for single particles.
- Defocus range about 0.5 to 2.5 um underfocus; a wider spread is fine, a single value is not.
- CTF fit resolution: most micrographs better than 4 to 6 A; a curate cut-off near 5 to 7 A is common.
- Ice: thick ice gives poor CTF fits and low contrast; relative ice thickness well above the dataset median is suspect.
- Total motion: early frames move most; very large motion over a whole session points to stage drift or charging.
