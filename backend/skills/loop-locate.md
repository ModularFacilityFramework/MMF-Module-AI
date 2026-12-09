---
name: loop-locate
description: Camera skill (one picture). Finds the crystal-mounting loop and the crystal in a back-lit sample-camera picture on the goniometer; gives their positions in the picture's pixels, the loop's kind and its size, and what is wrong with the picture.
live: true
reply: locate
kinds: nylon_loop, microloop, micromount, mesh, litholoop, other
problems: out_of_focus, loop_edge_on, washed_out, too_dark, ice, bubble, several_objects
image: 1280 jpeg 90
deadline_s: 10
thinking: off
min_confidence: 0.5
over_exposed_above: 0.5
---
# Find the loop and the crystal (sample camera)

The picture is the sample camera of a crystallography goniometer: back-lit, so the background is bright and the
objects are dark or coloured. A pin enters from one side; at its end a stem holds the loop head. The instrument
sends its goniometer angles and, when it knows it, the scale (micrometres per pixel). The system turns your 0 to
1000 positions into pixels and works out the size; you only say where things are and what they are.

## What to give
1. `found`: true when a loop head is visible, even partly. False for an empty picture, only a pin, or only the stem.
2. `loop`: the box of the loop head only: the ring or the film around the opening, from its far tip to where it meets
   the stem. Never the stem, the pin or the shadow. The pin is the thick dark rod (often coming in from the picture's
   edge); the loop head is at the other end of the thin stem, away from the pin, and is often much fainter than the
   pin: an empty nylon ring may be only a thin grey line. For a mesh or a micromount the head is the holed part, not
   its solid stem. If part of the head runs out of the picture, box the visible part.
3. `opening`: the box of the clear opening inside the head: the inside of a nylon ring or polyimide loop, the round
   hole of a micromount, the whole holed area of a mesh. The size is measured from this box.
4. `crystal`: its centre [x,y] when a crystal is visible, otherwise null: a dark or tinted object, usually in the
   opening or on the film, with straight edges, flat faces or sharp corners, sometimes with coloured edges. If there
   are several, give the largest. Not a crystal: ice (frosty, grey, ragged edges), bubbles (round with a bright
   centre and a dark rim), fibres, dirt on the film, the ring itself.
5. `kind`: what the loop is:
   - `nylon_loop`: a thin round or oval ring of fibre, its two ends twisted into the stem;
   - `microloop`: a flat polyimide loop: a thin, solid, amber or brown ring of film joined to a flat stem;
   - `micromount`: a flat polyimide sheet narrowing to a tip, with one round hole (the aperture) near the tip;
   - `mesh`: polyimide film with a grid of small holes;
   - `litholoop`: a very thin, even, flat ring with a straight flat stem, often with a fine pointed tip;
   - `other`: a mount that is none of these; `unknown` when you cannot tell (washed out, edge-on, too small).
6. `problems` (only those that apply; the system adds over-exposure, a loop cut by the edge, no crystal seen and low
   confidence itself):
   - `out_of_focus`: the loop's edges are blurred;
   - `loop_edge_on`: the head looks like a line or a thin ellipse (seen from the side; turning 90 degrees helps);
   - `washed_out`: thin parts (fibre, the ring's edges) disappear into the bright background;
   - `too_dark`: the background is grey or dark and the objects are hard to tell apart;
   - `ice`: frosty or crystalline ice on or around the loop;
   - `bubble`: bubbles in the liquid in the loop;
   - `several_objects`: more than one loop or mount in the picture.

## Judging
- A washed-out picture (much of it pure white) may hide the thin fibre of a nylon ring. Use what remains (the twisted
  ends, the far tip, a liquid film, the crystal) and lower the confidence; never draw a box where nothing is visible.
- The liquid film in a loop is usually slightly darker than the background and fills the opening; it helps to find
  a faint ring.
- `loop_confidence` and `crystal_confidence`: 0.9 for a sharp, whole loop with clear edges; 0.6 to 0.8 when it is
  faint, partly cut or edge-on; below 0.5 when you are guessing from very little.
