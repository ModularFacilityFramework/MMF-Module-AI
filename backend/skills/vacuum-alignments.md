---
name: vacuum-alignments
description: The order of the AI vacuum alignments TemControl runs on the Tundra (MiCo's User Alignments, ToolReadiness TEM, specimen unloaded): three blocks of live skills, one AI session per step. For questions about the alignment run, what each step does, and what to do when one fails.
when: Questions about the AI vacuum alignments, the user alignments run, the order of the alignment steps, or why a step failed.
---
# AI vacuum alignments (TemControl)

TemControl runs the sequence itself: one AI session per step, loop mode, with that step's live skill. A step that
fails is noted and the run goes on. No specimen is loaded. TemControl sets each block's optics first.

1. Hole/Eucentric (Microprobe, 13000x, intensity 0.375): beam-centre, c2-centring, gun-tilt, gun-shift, beam-centre.
2. Data Acquisition (Nanoprobe, 21000x, intensity 0.375): beam-centre, c2-centring, parallel-illumination,
   condenser-stigmation, objective-aperture, beam-centre.
3. Atlas/GridSquare (Microprobe, 2300x, spot size 4): beam-centre, c2-centring, beam-centre.

What each step does:
- beam-centre: the whole beam on the picture, centred within 2 % of its width.
- c2-centring: the C2 aperture centred (focused beam centred, then the beam spread to 40 % stays centred).
- gun-tilt: the gun tilt where the beam is brightest (a step either way is dimmer).
- gun-shift: the beam stays in place between spot sizes 9 and 3 (within 2 %).
- parallel-illumination: the parallel-beam intensity, found in diffraction.
- condenser-stigmation: the beam round just under, at and just over focus.
- objective-aperture: the objective aperture centred on the central beam in diffraction, then taken out.

When a step fails: read its session log in TemControl (the reason before each action and the refusals). The gun
steps restore the gun tilt and shift themselves on failure. A failed beam-centre or c2-centring usually means no
beam (valves, blanker, screen, exposure): the operator checks the column before the next run.
