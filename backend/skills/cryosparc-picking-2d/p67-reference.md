# P67 reference: picking and 2D classes (read from cryoSPARC on 05/12/2026)

Training project P67 (apoferritin). The numbers are the jobs that led to the best maps.
Use them to compare a new run of the same dataset; another dataset will differ.

| | W2: E. coli apoferritin, 200 kV | W1: apoferritin (horse, by its title), 100 kV |
|---|---|---|
| Movie pixel size | 0.574 Å entered, EER upsampling 2: movies and micrographs 0.287 Å/px (Patch Motion J85, no output crop, 8192 px) | 0.6972 Å, EER upsampling 2 (micrographs 0.349 Å/px) |
| Blob Picker | diameter 120 to 150 Å | 120 to 150 Å, later a template picker at 135 Å |
| Particles picked | 688,939 | not recorded here |
| Extract | J108: box 800 (229.6 Å) Fourier-cropped to 400 -> particles 0.574 Å/px, 292,185 (fed the best map); J143: box 600, no crop, 0.287 Å/px; two 600 -> 256 jobs never finished | box 600 cropped to 150; later 600 cropped to 300 |
| 2D classes | 50 classes, no mask; 3 rounds of 2D plus 1 | 50 classes, mask 130 to 135 Å |
| Particles in the final map | 255,861 | 318,616 |

Workspaces W3 and W4 have no completed picking or 2D jobs yet.
