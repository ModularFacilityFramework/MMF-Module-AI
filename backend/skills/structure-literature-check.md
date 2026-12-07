---
name: structure-literature-check
description: Is a structure already published? Finds every PDB and EMDB entry of a protein (organism, construct, tags, method, resolution, instrument, release date, citation, preprint or not) and answers with an evidence table and the date checked, never "not published" without it.
groups: cryoEM, MX
command: literature
when: The person asks whether a structure (for example E. coli beta-galactosidase, or their protein) has been published or deposited, what structures of a protein exist, or what resolution and instruments others used.
examples:
  - /literature E. coli beta-galactosidase
  - Has a cryo-EM structure of E. coli beta-galactosidase been published?
  - Which structures of human transferrin receptor exist and at what resolution?
  - Is there an EMDB map of our protein?
---
# Is it published? Structures of a protein

## Search, in this order
1. **PDB:** the PDBe tool (its search operations) by protein name and source organism; for a person's entries,
   entries_by_author. Also search synonyms (beta-galactosidase, LacZ, beta-gal; a gene name and a protein name; a related family member is a different protein).
2. **Details of each entry:** the PDBe tool's entry operations: source organism, expression host, construct and tags,
   method, resolution, instrument and voltage (for cryo-EM), release date, primary citation (journal, year, DOI).
3. **EMDB:** maps without a model do not appear in a PDB search. Search EMDB (the EMDB public API through web_read,
   or web_search for "EMDB <protein> <organism>").
4. **Papers and preprints:** publications_by_author or the literature search of the BioMCP tool for the citations found;
   a bioRxiv DOI means a preprint, say so.

## Answer
- A table: entry, what (organism, construct, tags), method, resolution, instrument, released, citation, preprint yes/no.
- Separate what is the same protein from what is only similar (for example a human protein made in E. coli is not
  the E. coli protein).
- Then what may still be new (untagged, another instrument class, a peer-reviewed paper), as a suggestion, not a fact.
- Always the date the search was made and the tools used. Never say "not published" or "never solved" without the table;
  if a search failed, say which and that the answer is incomplete.
- Every entry code, number and citation comes from a tool result in this answer, never from memory.
