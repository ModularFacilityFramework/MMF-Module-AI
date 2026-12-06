# P67 reference: ab initio and refinement (read from cryoSPARC on 05/12/2026)

| | W2: E. coli apoferritin, 200 kV | W1: apoferritin (horse, by its title), 100 kV |
|---|---|---|
| Ab initio | 1 class, C1 | 6 classes |
| Refinement | symmetry O, then per-particle defocus, then global CTF refinement | O, per-particle defocus, global CTF, reference-based motion correction |
| Best map | J122 (homogeneous refinement, O): 2.5788 Å (GSFSC 0.143), map 400 px at 0.574 Å/px, cFAR 0.39 | J70: 2.96 Å (a non-uniform refinement gave 3.09 Å, no better) |
| B-factor (Guinier) | 92.37 Å² (cryoSPARC: -92.37) | about 179 Å² |
| Particles | 255,861 | 318,616 |

Expected for apoferritin by voltage, roughly: 300 kV about 1.5 to 2 Å, 200 kV about 2 to 2.5 Å, 100 kV about 2.5 to 3.5 Å. Name the microscope only from `cryoem_microscope` (the cryoem-microscope skill), never from the voltage alone.
No CTF refinement or local resolution job has completed in P67 on its own; those numbers come with the first runs.
