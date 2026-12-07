---
name: cryoem-methods
description: Writes the Materials and methods paragraphs of a cryo-EM experiment (single particle or tomography) from the experiment's records and its cryoSPARC jobs only - sample and grid preparation, data collection, image processing, the facility's acknowledgement - with every missing value marked [to check] and software cited from a checked list.
groups: cryoEM, General
command: methods
when: The person (or the CryoEM module's "Write with AI" button) wants the Materials and methods text of a cryo-EM experiment recorded in MFF - grids, data collection and processing of its datasets.
examples:
  - /methods experiment 12
  - /methods experiment 12 line 3
  - Write the materials and methods for experiment 12
---
# Materials and methods of a cryo-EM experiment

## Read, in this order (nothing else)
1. `cryoem_methods_facts` with the experiment (and the line, if given). It gives the facility and its acknowledgement
   wording, the samples taken forward with their grid preparation, and each dataset: kind (single particle or
   tomography), data collection values and its final cryoSPARC job. Each value is recorded, entered by hand or MISSING.
2. For each dataset with a final job: `cryosparc_job_chain` (project and final job), then `cryosparc_job_results` of the
   final job (resolution at FSC 0.143, B-factor, particles, map box and pixel). Never other jobs or other projects.
3. `read_skill_file` of this skill: `templates.md` (the paragraphs to fill), then `citations.md` (the only references).
Do not search the web or the literature, do not plan jobs, and do not ask anything: write the whole text at once.
If a tool fails, its values are [to check]: never look for the job or the record another way, and never write about
tools, failures or what you will do. The text starts with its first heading.

## Write
- Paragraphs only, past tense, under these headings: **Sample and grid preparation**, **Data collection**,
  **Image processing** (one paragraph per dataset; the single-particle or tomography template of `templates.md`),
  **Acknowledgements**. No data collection table (the page builds it from the records), no results or interpretation,
  no model building unless the records give it.
- Every value comes from the tools, with its unit as given (kV, e/Å², Å/px, µm, s). Dates are not needed in the text.
- A value the tools mark MISSING, or do not give: **[to check: <what>]** in its place (for example
  "a total dose of **[to check: total dose]** e/Å²"). Never a typical value, never a guess, never "approximately".
- A value "entered by hand" is used as given. A sample marked restricted: only its name and grid preparation.
- Software: name and version as the records give them (the cryoSPARC version from the job chain). Cite only from
  `citations.md`, as (First author et al., year), and list the cited ones under **References** (after Acknowledgements), as written
  there. Software or a method not in that list: its name with **[citation to check]**.
- Job names as cryoSPARC names them (Patch Motion Correction, Patch CTF Estimation, Non-Uniform Refinement, ...), with
  the settings the chain shows as changed from the default, and the defaults that matter for methods (symmetry, box,
  Fourier crop, number of classes, mask). Particle and micrograph numbers from the chain or the results, per job.
- Microscope, detector and energy filter: as the facts give them. The maker only from the list in `templates.md`.
- The acknowledgement: the facility's wording exactly as given (without quotation marks); missing:
  **[to check: acknowledgement wording of the facility]**.
- Last, after References: **To check**, one line per [to check] item, in the order they appear. Nothing after it: no question, no offer.
