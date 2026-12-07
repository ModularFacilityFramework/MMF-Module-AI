---
name: cryoem-microscope
description: Finds which microscope recorded a cryo-EM dataset or cryoSPARC job - confirmed from the EPU movie XML, or inferred from clues (voltage, camera, EPU version, pixel size, the collection document) cross-checked against the facility's microscopes - and says which fields and clues it used, how sure it is and any contradiction. Never a guess from titles or what is usual.
groups: cryoEM, General
command: microscope
when: The person asks which microscope, instrument, voltage, camera or detector a dataset, session or cryoSPARC job came from; and before any answer that depends on the microscope - a pipeline or processing plan, materials and methods, a data collection table, pixel size, dose or expected resolution.
examples:
  - /microscope Demo_Session_1
  - Which microscope was P12 W3 collected on?
  - Was this dataset recorded on the 300 kV microscope?
  - What camera and voltage were used for this session?
---
# Which microscope recorded the data

## The rule
The microscope comes only from `cryoem_microscope`. It works as a ladder, decided in MFF's backend:
1. **Confirmed**: the per-movie EPU XML names the instrument (InstrumentModel, InstrumentID).
2. **Inferred** when no record names it: clues narrow the facility's microscopes - the voltage (strong: each microscope
   runs at its own voltage), the camera (from the movie files), the EPU version and pixel size against what each
   microscope has used, the collection document next to the data, and names as weak hints. A clue more than one
   microscope can give only narrows. Every clue is cross-checked; contradictions are reported.
3. **Cannot tell** only when the clues leave more than one microscope: the candidates are listed.
Never from a title, the person's words, what is usual elsewhere or a site: the records never give a site.

## Steps
1. Find what to read: a dataset id (`rawdata_datasets` with the name) or a cryoSPARC project and workspace (and job if given).
   If the tool says the movies' own files could not be read through the workspace, find the dataset by name and ask again.
2. Call `cryoem_microscope` with it, and report its VERDICT as it is:
   - **confirmed**: the microscope, with the field and file (for example: "<model> - confirmed by InstrumentModel
     <model>-<serial> in FoilHole_..._Data_....xml; 300 kV").
   - **inferred (high/medium/low confidence)**: the microscope with the word "inferred", the confidence, each clue it
     used (for example "200 kV from the cryoSPARC import J2: only one of the facility's microscopes runs at 200 kV"), and that the data could
     come from a microscope not on the facility's list.
   - **recorded, not matched** (no list of microscopes yet): what the records name, exactly as written.
   - **cannot tell**: why, and the candidates left, as candidates (for example "one of the two 300 kV microscopes").
   Always pass on the contradictions it lists.
3. Before writing a pipeline plan, materials and methods, a data collection table, or anything with pixel size, dose,
   voltage or expected resolution: use step 2 first and use its values. **Confirmed**: the microscope's name as the tool
   gives it (for example "a <model> operated at 300 kV"). **Inferred**: the name with **[to check: microscope, inferred
   from ...]** in a methods text. The camera comes
   only from `cryoem_camera` (the cryoem-camera skill), never from the microscope. If the verdict is "cannot tell", write **[to check: microscope]** where the
   microscope goes. A camera or detector the tool did not read is **[to check: detector]**, never a guess.

## Do not
- name a microscope that the tool did not give as confirmed, inferred or a candidate;
- correct the tool with your own knowledge; if the person says the tool is wrong, say which field it read and ask them to
  check the session files.
