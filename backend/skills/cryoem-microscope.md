---
name: cryoem-microscope
description: Finds which microscope recorded a cryo-EM dataset or cryoSPARC job from the data's own records (EPU session and movie XML, movie headers, the cryoSPARC import settings, the dataset record), matched against the facility's microscopes, and says which field it used - or that it cannot tell, and why. Never guesses.
groups: cryoEM, General
command: microscope
when: The person asks which microscope, instrument, voltage, camera or detector a dataset, session or cryoSPARC job came from; and before any answer that depends on the microscope - a pipeline or processing plan, materials and methods, a data collection table, pixel size, dose or expected resolution.
examples:
  - /microscope Demo_ABC_010126
  - Which microscope was P67 W2 collected on?
  - Was this dataset recorded on the Tundra?
  - What camera and voltage were used for this session?
---
# Which microscope recorded the data

## The rule
The microscope comes only from `cryoem_microscope`. Never from the voltage alone, the pixel size, the project or dataset title,
the person's group, earlier answers, reference files or what is usual. Several microscopes can share a voltage or a camera,
and data can come from another facility.

## Steps
1. Find what to read: a dataset id (`rawdata_datasets` with the name) or a cryoSPARC project and workspace (and job if given).
2. Call `cryoem_microscope` with it. It reads the records and matches them against the facility's microscopes in the
   backend; its VERDICT is final:
   - **identified**: name the microscope exactly as given, with the field and file it came from
     (for example: "Tundra, from InstrumentModel in the EPU session file EpuSession.dm; 100 kV from AccelerationVoltage").
   - **recorded, not matched** (MFF has no list of the facility's microscopes yet): say what the records name, exactly as
     written (for example "InstrumentModel TUNDRA, InstrumentID 9963484 in FoilHole_..._Data_....xml"), and that it is not
     matched to the facility's list. Do not turn it into another name.
   - **cannot tell**: say you cannot tell which microscope it was, and the reason the tool gives (no record names it, the
     records disagree, it is not one of the facility's microscopes). Give the facts that are known (voltage, camera, pixel
     size) as facts, and the microscopes that would fit only as "possible", never as the answer. Ask the person if it matters.
3. Before writing a pipeline plan, materials and methods, a data collection table, or anything with pixel size, dose,
   voltage or expected resolution: use step 2 first and use its values. If the verdict is "cannot tell", write
   **[to check: microscope]** where the microscope goes.

## Do not
- name a microscope that the tool did not give as identified;
- correct the tool with your own knowledge; if the person says the tool is wrong, say which field it read and ask them to
  check the session files.
