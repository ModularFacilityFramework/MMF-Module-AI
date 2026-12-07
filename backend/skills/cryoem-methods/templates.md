# Paragraph templates (fill from the tools; drop a sentence whose values are all missing only if it says nothing else)

Values in <angle brackets> come from the tools. A missing one becomes **[to check: <what>]**, naming the value only
("[to check: exposure time]", never "[to check: over exposure time]"). Parts in {braces} are optional: written when the
records give their value, left out completely when they do not (no mark). Never copy the brackets or braces. The
numbers in examples are invented.

## Sample and grid preparation (one sentence group per sample)
<sample name> (<concentration with unit>, in <buffer>) was applied (<volume> µl) to <grid type> grids, glow-discharged
<glow discharge settings>. Grids were blotted for <blot time> s at blot force <blot force>, <humidity> % humidity and
<temperature> °C, and plunge-frozen in liquid ethane using a <vitrification device>.

## Data collection: single particle
Data were collected at <facility> on a <microscope> operated at <voltage> kV, with a <detector> in <detector mode> mode,
{using an energy filter (<energy filter model>) with a slit width of <slit> eV,} using <acquisition software and version>.
<number of movies> movies were recorded at a nominal magnification of <magnification> (pixel size <pixel size> Å/px),
with a total dose of <total dose> e/Å², and a defocus range of <defocus min> to <defocus max> µm.
After the dose, add only the ones the records give (nothing for the others): "over <exposure time> s", "in <frames>
frames", "in <EER fractions> EER fractions"; after the defocus range: "in steps of <step> µm".
A slit width alone does not name the filter: without its model write "an energy filter **[to check: energy filter model]**".
Example (invented): "6,000 movies were recorded at a pixel size of 0.83 Å/px with a total dose of 50 e/Å²."

## Data collection: tomography
Tilt series were collected at <facility> on a <microscope> operated at <voltage> kV with a <detector> <energy filter>,
using <acquisition software>. <number of tilt series> tilt series were recorded from <tilt min>° to <tilt max>° in
<tilt step>° increments using a <tilt scheme> scheme (Hagen et al., 2017 when the scheme is dose-symmetric), at a pixel
size of <pixel size> Å/px, a dose of <dose per tilt> e/Å² per tilt (total <total dose> e/Å²) and a target defocus of
<defocus range> µm.

## Image processing: single particle (cryoSPARC; follow the job chain in its order)
Describe every job of the chain, in its order, one by one: never merge two jobs and never skip one (a second Extract
From Micrographs, for example a re-extraction without crop for the refinement, is its own sentence). A pixel size only
as the chain gives it for that job; never compute one. Particle numbers as the chain gives them for each job.
Processing was done in cryoSPARC v<version> (Punjani et al., 2017). Movies were motion-corrected with Patch Motion
Correction <dose weighting; EER fractions> and CTF parameters were estimated with Patch CTF Estimation. <n> micrographs
were kept after Curate Exposures <cut-off as set>. Particles were picked with <picker and its diameters>, and <n>
particles were extracted with a box of <box> px {Fourier-cropped to <crop> px} {(<particle pixel> Å/px)}. After <n> rounds
of 2D classification (<classes> classes), <n> particles were kept. An initial model was made by Ab-Initio Reconstruction
(<classes> classes) {and cleaned by Heterogeneous Refinement}. {The particles were re-extracted with a box of <box> px
(<particle pixel> Å/px).} <the refinement job's name> {(Punjani et al., 2020 for Non-Uniform Refinement)} with <symmetry>
symmetry {with per-particle defocus and global CTF refinement} gave a map at <resolution> Å (gold-standard FSC 0.143;
Rosenthal & Henderson, 2003) from <n> particles, with a B-factor of <B-factor> Å². {Reference Based Motion Correction,
Global and Local CTF Refinement: as in the chain.} {Local resolution was estimated with <job>.}
Example (invented): "Non-Uniform Refinement with C1 symmetry gave a map at 3.2 Å from 182,000 particles."

## Image processing: tomography
Write only the steps the records give (the job chain, or the facts). Tilt-series alignment, reconstruction, CTF
estimation, denoising and subtomogram averaging: the software and version for each, as recorded, cited from
`citations.md`; anything not recorded is **[to check: ...]**.

## Makers (only for an instrument the facts name; in brackets after it: "a Titan Krios G4 (Thermo Fisher Scientific)")
- Titan Krios, Glacios, Talos Arctica, Tundra; Falcon detectors; Selectris energy filters; EPU, Tomo: Thermo Fisher Scientific.
- K2, K3 detectors; BioQuantum and GIF energy filters: Gatan.
- CRYO ARM microscopes: JEOL.
- Vitrobot: Thermo Fisher Scientific. EM GP: Leica Microsystems. Chameleon: SPT Labtech.
- Any other: the name only, with **[to check: manufacturer]**.
