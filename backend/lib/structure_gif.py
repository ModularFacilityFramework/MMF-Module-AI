# Renders protein and nucleic-acid structures (mmCIF or PDB) as images and an
# animated GIF, headless, for the pdb_structure_images tool. Runs in the code
# sandbox (structureTools.js): reads /work/in/spec.json and the structure files
# next to it, writes the GIF (and PNG stills) to /work/out.
#
# Each structure is drawn as a trace of its chains (CA for proteins, P for
# nucleic acids), one colour per chain, with depth shading, ligands as dots,
# and its PDB code written on the image. "frames" gives one image per
# structure; "rotate" turns each structure once around the vertical axis.
import json, math, os, sys
import numpy as np
import gemmi
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.collections import LineCollection
from PIL import Image

WORK = os.environ.get('WORK', '/work')
spec = json.load(open(os.path.join(WORK, 'in', 'spec.json')))
mode = spec.get('mode', 'frames')
size = int(spec.get('size', 480))
seconds = float(spec.get('seconds', 1.0))
turn_frames = int(spec.get('turn_frames', 24))
out_name = spec.get('name', 'structures.gif')
COLOURS = plt.get_cmap('tab10').colors + plt.get_cmap('Dark2').colors


def load(path):
    st = gemmi.read_structure(path)
    st.setup_entities()
    st.remove_hydrogens()
    model = st[0]
    chains = []
    ligands = []
    for ch in model:
        trace = []
        for res in ch:
            info = gemmi.find_tabulated_residue(res.name)
            if res.het_flag == 'H' or (info is None or not (info.is_amino_acid() or info.is_nucleic_acid())):
                if res.het_flag == 'H' and not res.is_water() and len(res) >= 4:
                    ligands.extend([a.pos.tolist() for a in res])
                continue
            atom = res.find_atom('CA', '*') or res.find_atom('P', '*')
            if atom:
                trace.append(atom.pos.tolist())
        if len(trace) >= 2:
            chains.append(np.array(trace))
    if not chains:
        raise ValueError('no protein or nucleic-acid chain')
    method = (st.info['_exptl.method'] if '_exptl.method' in st.info else '').strip().strip("'").lower()
    res = st.resolution
    return {'chains': chains, 'ligands': np.array(ligands) if ligands else np.zeros((0, 3)), 'method': method, 'resolution': res}


def orient(s):
    allp = np.vstack(s['chains'])
    centre = allp.mean(axis=0)
    # principal axes: the longest axis across the image
    u, w, vt = np.linalg.svd(allp - centre, full_matrices=False)
    rot = vt
    if np.linalg.det(rot) < 0:
        rot[2] *= -1
    s['chains'] = [(c - centre) @ rot.T for c in s['chains']]
    if len(s['ligands']):
        s['ligands'] = (s['ligands'] - centre) @ rot.T
    s['radius'] = max(float(np.max(np.linalg.norm(c[:, :2], axis=1))) for c in s['chains']) or 1.0
    s['radius3'] = max(float(np.max(np.linalg.norm(c, axis=1))) for c in s['chains']) or 1.0
    return s


def draw(s, code, angle, title=True):
    a = math.radians(angle)
    r = np.array([[math.cos(a), 0, math.sin(a)], [0, 1, 0], [-math.sin(a), 0, math.cos(a)]])
    fig = plt.figure(figsize=(size / 100, size / 100), dpi=100)
    ax = fig.add_axes([0, 0, 1, 1])
    ax.set_facecolor('white')
    ax.set_xlim(-1.08, 1.08)
    ax.set_ylim(-1.08, 1.08)
    ax.set_aspect('equal')
    ax.axis('off')
    R = s['radius3']
    segs, cols, widths, depth = [], [], [], []
    for k, c in enumerate(s['chains']):
        p = (c @ r.T) / R
        base = np.array(COLOURS[k % len(COLOURS)])
        d = np.linalg.norm(np.diff(c, axis=0), axis=1)
        for i in range(len(p) - 1):
            if d[i] > 8.0:  # a gap in the chain (CA-CA or P-P too far apart)
                continue
            z = (p[i, 2] + p[i + 1, 2]) / 2
            shade = 0.45 + 0.55 * (z + 1) / 2  # nearer is brighter
            segs.append([p[i, :2], p[i + 1, :2]])
            cols.append(tuple(np.clip(base * shade + (1 - shade) * 0.15, 0, 1)))
            widths.append(1.0 + 2.2 * (z + 1) / 2)
            depth.append(z)
    order = np.argsort(depth)
    lc = LineCollection([segs[i] for i in order], colors=[cols[i] for i in order], linewidths=[widths[i] for i in order], capstyle='round')
    ax.add_collection(lc)
    if len(s['ligands']):
        q = (s['ligands'] @ r.T) / R
        ax.scatter(q[:, 0], q[:, 1], s=6, c='#d6336c', zorder=3, linewidths=0)
    if title:
        ax.text(-1.04, 1.04, code, fontsize=max(14, size // 18), fontweight='bold', va='top', ha='left', color='#111')
        info = ', '.join(x for x in [s['method'], f"{s['resolution']:.2f} Å" if s['resolution'] else ''] if x)
        if info:
            ax.text(-1.04, -1.04, info, fontsize=max(8, size // 48), va='bottom', ha='left', color='#555')
    fig.canvas.draw()
    img = Image.frombuffer('RGBA', fig.canvas.get_width_height(), fig.canvas.buffer_rgba()).convert('RGB')
    plt.close(fig)
    return img


frames, durations, done, failed = [], [], [], []
for e in spec['entries']:
    code = e['id']
    try:
        s = orient(load(os.path.join(WORK, 'in', e['file'])))
    except Exception as err:  # noqa: BLE001 - one bad entry must not stop the others
        failed.append(f"{code} ({err})")
        continue
    if mode == 'rotate':
        for k in range(turn_frames):
            frames.append(draw(s, code, 360.0 * k / turn_frames))
            durations.append(int(round(seconds * 1000 / turn_frames)))
    else:
        frames.append(draw(s, code, 0))
        durations.append(int(round(seconds * 1000)))
    done.append(f"{code} ({len(s['chains'])} chain{'s' if len(s['chains']) != 1 else ''})")

os.makedirs(os.path.join(WORK, 'out'), exist_ok=True)
if frames:
    pal = [f.convert('P', palette=Image.ADAPTIVE, colors=128) for f in frames]
    pal[0].save(os.path.join(WORK, 'out', out_name), save_all=True, append_images=pal[1:], duration=durations, loop=0, optimize=True, disposal=2)
    if spec.get('still') and mode == 'frames' and len(frames) == 1:
        frames[0].save(os.path.join(WORK, 'out', out_name[:-4] + '.png'))
print(json.dumps({'images': len(frames), 'done': done, 'failed': failed, 'file': out_name if frames else None}))
