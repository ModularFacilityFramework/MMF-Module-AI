---
name: cryoem-camera
description: Finds which camera (detector) recorded a cryo-EM dataset or cryoSPARC job - confirmed from the EPU movie XML (model, EPU camera name, location, counting, energy filter slit), or inferred from clues (frame size, format with other clues, gain file, the collection document, the cameras seen on that microscope) with cross-checks - and says which clues it used and how sure it is. Never from the microscope or a file format alone.
groups: cryoEM, General
command: camera
when: The person asks which camera, detector, energy filter or slit recorded a dataset, session or cryoSPARC job, or its movie format, frames or readout size; and before any answer that names a camera - a data collection table, materials and methods, a pipeline plan that depends on the camera (EER, gain, frames).
examples:
  - /camera Demo_Session_1
  - Which camera recorded P12 W3?
  - Was an energy filter used for this session?
  - What detector should I put in the methods for this dataset?
---
# Which camera recorded the data

## The rule
The camera comes only from `cryoem_camera`, a ladder decided in MFF's backend:
1. **Confirmed**: the per-movie EPU XML names it (DetectorCommercialName, the model as the maker writes it; the EPU
   camera name, which also tells the camera's position, for example before or after an energy filter).
2. **Inferred** when no record names it: the movie frame size (a camera's sensor size, strong), the format together with
   other clues (most cameras can write TIFF and MRC, so a format alone says little), the gain file type, the collection
   document, and the cameras seen on that microscope in the facility's data. Contradictions are reported.
3. **Cannot tell** when the clues leave more than one camera: the candidates are listed.
Never from the microscope alone, the voltage, a file format alone, a title or what is usual. No energy filter value in
the records means none is recorded, not that there was none.

## Steps
1. Find what to read: a dataset id (`rawdata_datasets` with the name) or a cryoSPARC project and workspace.
2. Call `cryoem_camera` with it and report its VERDICT as it is:
   - **confirmed**: the model and EPU camera name with the field and file; add what the tool read (location, electron
     counting, energy filter slit as written in the file, readout area, exposure time, fractions, movie frames).
   - **inferred (confidence)**: the camera with the word "inferred", the confidence and each clue (for example
     "<width> x <height> px frames: the sensor size of <model>").
   - **cannot tell**: why, and the candidates left, as candidates.
   Always pass on the contradictions it lists.
3. For the microscope, use `cryoem_microscope` (the cryoem-microscope skill): a camera never tells the microscope either.
4. In materials and methods or a data collection table: a confirmed camera as given (for example "a <model> direct
   electron detector (<EPU camera name>) in electron-counting mode"); an inferred one with **[to check: detector, inferred from
   ...]**; none: **[to check: detector]**.

## Do not
- name a camera, detector maker or energy filter model that the tool did not give as confirmed, inferred or a candidate;
- give a unit the file does not give (the slit width is written without a unit: say "as written in the file").
