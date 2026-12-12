# Rules of thumb for cryoSPARC parameters (check unusual cases with cryoem_search)

## Terms (use them exactly)
- cFAR: conical FSC area ratio, from cryoSPARC's orientation diagnostics; about 1 isotropic, below about 0.5 suggests
  preferred orientation (for high symmetry see Orientation below).
- Curate Exposures selects micrographs (exposures), never particles; particle numbers come from extraction, Select 2D
  and the refinements.
- Local CTF Refinement refines per-particle defocus; Global CTF Refinement refines per-group beam tilt, trefoil,
  4th-order aberrations (spherical aberration, tetrafoil) and anisotropic magnification. Neither corrects motion (that is Reference Based
  Motion Correction).
- Expected resolution: use the dataset's own voltage (from cryoem_microscope), not another microscope's.
- Name only sources you read in this answer (a tool, a skill file or a page cryoem_search returned); never "the guide
  says" or "the standard recommendation" without such a page. Put words in quotation marks only when they are in a
  page you read in this answer, exactly, adding nothing inside the marks (a note goes outside, in brackets).
  Cite only pages about the same problem (a Topaz or MotionCor2 thread is no source for an extraction error).
- Facts about the data come only from its records: name the sample, species or instrument only when a record says it,
  and say which (for example "the workspace title says E. coli ferritin"). Never attach a claim to a named
  microscope (for example "especially on a Tundra") unless a record or a page read says it.

## Resolution words
- A smaller number in A is a better resolution: 3.15 A is better than 3.20 A (an improvement of 0.05 A).
- Box against the particle: "the box is 1.9 x the diameter" (box in A / diameter), never "oversampling".
- A resolution is always a larger number than Nyquist: say "within the Nyquist limit (1.15 A)" or "coarser than Nyquist",
  never "below Nyquist". A smaller number in A is a better (higher) resolution.
- Comparing with a range: a larger number is worse. 2.6 A against "1.7 to 2.5 A" is just outside the range, on the worse
  side (not "at the lower end"); 2.0 A is inside it; 1.6 A is better than usual.
- Do not blame the voltage when the result is close to what that voltage gives: for apoferritin, 2.6 A at 200 kV (usual
  1.7 to 2.5 A) is just outside the usual range; the steps that close the gap are motion and CTF refinement, not a new microscope.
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
- One rule: box (px) = about 2 x the longest particle dimension / micrograph pixel, even. `cryoem_box_plan` computes it;
  give that one box (not a list of factors), so the same question gets the same answer.
- A Fourier crop bins (downsamples) the particles: the field of view stays, the pixel gets larger.
  New pixel = box x micrograph pixel / crop; Nyquist = 2 x new pixel. It never "upsamples".
- 2D classification (cleaning) and ab initio: crop to about 2.4 A/px (fast, low memory; the same as the CryoEM module's export).
- Refinement: crop to a pixel whose Nyquist is about 0.5 to 0.7 of the resolution aimed for. Aim at about 0.8 x the best
  resolution already reached in the workspace (from its refinements), not at a made-up target.
- Never recommend refining at an upsampled (EER x2) or super-resolution pixel (for example 0.4 A from EER x2 of 0.8 A): the extra Nyquist is
  useless and the memory and time cost is huge. Bin back to the physical pixel or coarser. A refinement does not
  "downsample internally": the particles are refined at the pixel they were extracted at.
- Start from the person's existing extraction: say whether it is already sensible, then suggest changes only if there is a
  reason. Never say a suggestion "matches" the existing one unless the box and crop are the same.
- Example (made-up numbers): a 120 A particle, micrographs 0.4 A from EER x2 of 0.8 A; an Extract job with box 600
  (240 A, 2.0x) cropped to 300 gives particles at 0.8 A, Nyquist 1.6 A. The refinements fed by that job DO use a
  Fourier crop: their 300 px at 0.8 A comes from the extraction's 600 px at 0.4 A. Read the crop from the Extract job's
  own record; never say "no crop" when the particle pixel is larger than the micrograph pixel.
- A box over about 1024 px needs a lot of GPU memory: crop.

## 2D classification
- Number of classes: about 50 to 200; roughly one class per 1,000 to 3,000 particles in early rounds (so 100 to 150 for
  300k particles), fewer for a clean dataset. More classes split views better but each must keep enough particles.
- Circular mask diameter: about 1.1 to 1.2 x the particle diameter.
- Junk classes: few particles, blurry, off-centre, ice or carbon. Remove them with Select 2D. The AI judges the classes
  itself (cryosparc_2d_classes: the class image and its numbers) and gives the reason for each class kept or dropped; the
  person's own choice wins.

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
  sharpen the map. Typical sizes: about 50 to 100 A^2 for a good rigid sample at 300 kV; larger at 100 to 200 kV (about
  -90 A^2 at 200 kV is in the usual range: do not call it large).

## Orientation (refinement)
- cFAR (cryoSPARC 5, orientation diagnostics): about 1 is isotropic; below about 0.5 suggests a preferred orientation.
  Give the value as the job reports it; never guess a value or invent other thresholds.
- High symmetry (O, I, D-groups of many copies; apoferritin is O): cFAR is computed on the symmetrised map and is not a
  sign that orientation limits the map; do not advise tilted collection, new grids, re-picking or heterogeneous
  refinement "to separate orientations" for it.
- A streaky or anisotropic map of a low-symmetry particle: confirm with Orientation Diagnostics (cFAR, directional FSC).
  Remedies that the sources give: orientation rebalancing of the particles, more of the rare views (re-picking with
  templates of them), and at the microscope tilted collection or other grids or additives. CTF refinement does not fix
  anisotropy. Report the GSFSC resolution as the resolution; the directional FSC describes the anisotropy.
- A gap of more than about 0.5 A between the loose and the tight-mask FSC, or a dip in the corrected curve, points to
  the mask.

## Apoferritin (and other rigid high-symmetry test samples) after a first good map
The usual next steps (for example a 2.6 A map at 200 kV): Reference Based Motion Correction, then Global CTF
Refinement (beam tilt, trefoil, 4th order (spherical aberration, tetrafoil), anisotropic magnification), then Local CTF
Refinement (per-particle defocus), then Non-Uniform Refinement with O symmetry. Reference Based Motion Correction is not
on the list of jobs the AI may plan: still give it first, for the person to run in cryoSPARC. Reference Based Motion Correction writes the
motion-corrected particles itself: feed them straight to Global CTF Refinement (no re-extraction step).

## GPU memory errors (cufftAllocFailed, CUDA out of memory)
Causes: the box is too large for the GPU, or other processes use the same GPU. In Extract From Micrographs the full box
is transformed before any Fourier crop, so a crop does not lower the extraction's own memory; it lowers the memory of
the jobs after it (2D, ab initio, refinement). Fixes for extraction: a smaller box (but keep about 2 x the diameter),
one job per GPU, a GPU with more memory. Fixes for later jobs: a Fourier crop at extraction. Neither the number of
particles nor a particle subset is a cause. "Number of GPUs to parallelize" does not change the memory each GPU needs (each GPU works
on its own micrographs); "one job per GPU" means no other job or program on the same GPU. Never say what software
version, patches or GPUs the facility has unless a tool or a page read says it.

## cryoSPARC names (use only these, or names shown by cryosparc_job_details or a page read)
- Extract From Micrographs (extract_micrographs_multi, cryoSPARC 5.1.2): "Extraction box size (pix)" (box_size_pix,
  pixels, not A; default 256), "Fourier-crop to box size (pix)" (bin_size_pix; default no crop), "Save results in
  16-bit floating point" (output_f16; default on), "Number of GPUs to parallelize" (compute_num_gpus; default 1),
  "Recenter using aligned shifts", "Force re-extract CTFs from micrographs", "Number of mics to extract" (default
  all). There is no second crop, no SSD and no batch setting on this job.
- box_px and fourier_crop_px are the names of the AI's own job-plan settings: in an answer use the cryoSPARC titles
  above.
- A queue message, an error or a log line is quoted only as the job's record gives it (never a made-up "No slots
  available"). "General knowledge" is not a source: a Sources part lists only pages read in this answer.
- Never name a parameter, a tab, a menu or a button that is not in this file, in cryosparc_job_details' parameters or
  on a page you read in this answer. Say "the box size" in plain words instead.

## Statistics from cryoSPARC's records
- The exposure statistics (CTF fit, defocus, astigmatism, ice) come from histograms: the quantiles are approximate.
- Total motion is not usable for EER movies (the record is wrong there): say so instead of judging motion.

## Data quality (what is usual, not a rule)
- Total dose about 40 to 60 e/A^2 for single particles.
- Defocus range about 0.5 to 2.5 um underfocus; a wider spread is fine, a single value is not.
- CTF fit resolution: good data usually fits at about 3 to 5 A; most micrographs should be better than 4 to 6 A; a
  curate cut-off near 5 to 7 A is common. 8 to 10 A on most micrographs is worse than usual (not "typical" or
  "acceptable"): say so first, then the causes and the checks.
- Ice: thick ice gives poor CTF fits and low contrast; relative ice thickness well above the dataset median is suspect.
- Total motion: early frames move most; very large motion over a whole session points to stage drift or charging.
