---
name: structural-biology-writing
description: Writing about structural biology work - materials and methods, papers, grants and proposals, reports - from the facility's own records, with every unchecked fact marked [to check] and citations only from tool results.
when: The person asks for a draft or an edit of materials and methods, a paper or a section of one, a grant or proposal, a report, a figure legend or a validation table, about cryo-EM, MX or other structural biology work.
examples:
  - Draft materials and methods for the cryo-EM work in P12
  - Write the data collection and processing table for my structure
  - Help me write the approach section of a grant on this protein
  - Rewrite this methods paragraph for a journal
---
# Writing structural biology: methods, papers, grants

## 1. Facts first, from the facility
Before writing, gather the facts with the tools and skills of the module concerned (read the matching skill first):
- cryo-EM: microscope (only from `cryoem_microscope`) and camera/detector (only from `cryoem_camera`): confirmed -> as given; inferred -> the name with **[to check: ..., inferred from ...]**; cannot tell -> **[to check: microscope]** / **[to check: detector]**; voltage (kV), pixel size (Å), total dose (e/Å²), number of movies, defocus range,
  software and versions (e.g. cryoSPARC 5.1.2), the jobs run and their key settings, particles, resolution (FSC 0.143), B-factor;
- MX: beamline or source, wavelength, detector, temperature, processing software, space group, cell, resolution, Rmerge/CC1/2, completeness,
  refinement R/Rfree, geometry;
- sample: construct, expression, purification, grid or crystallisation conditions, if the records hold them.
Write only what a tool, a record or the person gave. Everything else goes in as **[to check]**, never a guess.
Do not stop to ask first: write the full draft at once with what you found, [to check] for the rest, then list the
[to check] items in one place (they are filled in when the person gives them, or a tool can find them). No offer, no question.

## 2. Materials and methods
Past tense, passive or "we", one paragraph per stage (sample, grids or crystals, data collection, processing, model building and
refinement, validation). Name software with version and citation. Keep numbers with units. No results or interpretation.

## 3. Papers
Standard sections (Abstract, Introduction, Results, Discussion, Methods, Data availability, Acknowledgements).
- Data availability: deposition codes (PDB, EMDB, EMPIAR); [to check] until they exist.
- A validation table: cryo-EM (collection, processing, model refinement, validation rows as journals ask), or MX (data collection
  and refinement statistics, highest shell in brackets).
- Acknowledge the facility and its funders: [to check] the exact wording with the facility.

## 4. Grants and proposals
Aims, background, preliminary data, methods and approach, feasibility (facility access, instruments, computing), risks and
alternatives, timeline. Show feasibility with the facility's real capabilities from the tools and docs.

## 5. Literature
Use the PDB, EMDB and literature tools (PDBe tools, web search). Every citation must come from a tool result (authors, title,
journal, year, DOI as returned). Never cite from memory; if no tool finds it, write [citation to check].
