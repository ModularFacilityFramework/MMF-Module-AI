---
name: pdb-structure-gif
description: Pictures, an animated GIF or a turning movie of PDB entries (for example all entries by an author, or a list of PDB codes), with the PDB code on each image.
groups: MX, cryoEM
command: pdbgif
when: The person wants images, a GIF, a slide show or a turning movie of protein or nucleic-acid structures from the PDB, given by PDB code or by author.
examples:
  - /pdbgif 1LYZ 4HHB 2PTC
  - Make a GIF of all PDB entries by a given author, one second each, with the code on each image
  - A rotating movie of 4HHB
  - Show me pictures of my deposited structures
---
# Images and GIFs of PDB entries

1. Get the PDB codes.
   - Codes given by the person: use them as they are.
   - Entries by an author: call entries_by_author (PDBe tools) and page through all of them (rows and start) until you have every code. If the name is ambiguous, ask the person with ask_user before going on.
   - If the person did not say how many or which ones and there are very many (more than 250), ask with ask_user (choices such as "All", "The 50 most recent", "Only X-ray") and stop there.
2. Call pdb_structure_images once with all the codes, in the order wanted (newest first unless the person says otherwise):
   - one image per entry: mode "frames", seconds = how long each image shows (the person's number; 1 if not said);
   - each structure turning: mode "rotate" (at most 12 entries), seconds = one full turn;
   - name: a short file name ending in .gif.
   The tool downloads the files itself and gives the GIF to the person; the PDB code is written on each image. Do not write your own Python for this, and do not download the files first.
3. Answer in a few lines: how many entries are in the GIF, how long each image shows, and which entries could not be drawn and why (for example too large or not found).
4. For a closer look at one entry (ligands, chains, resolution), use fetch_structures, then read_structure_file or run_python on <CODE>.cif.
