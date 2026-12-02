// Tools for PDB entries: fetch_structures downloads coordinate files (mmCIF)
// from the RCSB PDB (or PDBe) into the chat, and pdb_structure_images draws
// entries as images and an animated GIF (one image per entry, or each entry
// turning) without a display, in the code sandbox (structure_gif.py), and gives
// the GIF to the person. The backend downloads (the sandbox has no network);
// only public PDB files are fetched, by their 4-character PDB code.
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const sandbox = require('./sandbox');

const ID_RE = /^[0-9][A-Za-z0-9]{3}$/;
const MB = 1024 * 1024;
const MAX_FILE_MB = 40; // one entry, unpacked: larger assemblies are left out
const MAX_IMAGES = 250;
const MAX_FETCH = 5; // files per answer (fileTools: 5 files per answer)
const PARALLEL = 6;
const SCRIPT = fs.readFileSync(path.join(__dirname, 'structure_gif.py'), 'utf8');

function ids(list, max) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : String(list || '').split(/[\s,;]+/)) {
    const id = String(raw).trim().toUpperCase();
    if (!id) continue;
    if (!ID_RE.test(id)) throw new Error(`"${String(raw).slice(0, 20)}" is not a PDB code (4 characters, starting with a digit)`);
    if (!out.includes(id)) out.push(id);
  }
  if (!out.length) throw new Error('give at least one PDB code');
  if (out.length > max) throw new Error(`at most ${max} PDB codes at once`);
  return out;
}

async function get(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(60000), headers: { 'User-Agent': 'MFF-AI (structure download)' } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`the PDB answered ${r.status}`);
  const len = Number(r.headers.get('content-length') || 0);
  if (len > MAX_FILE_MB * MB) throw new Error('too large');
  return Buffer.from(await r.arrayBuffer());
}

// One entry's mmCIF text: RCSB first, PDBe if RCSB does not have it or fails.
async function download(id) {
  let gz = null;
  try { gz = await get(`https://files.rcsb.org/download/${id}.cif.gz`); } catch (err) { gz = null; }
  let data;
  if (gz) {
    try { data = zlib.gunzipSync(gz, { maxOutputLength: MAX_FILE_MB * MB }); } catch (err) {
      throw new Error(err.code === 'ERR_BUFFER_TOO_LARGE' || err instanceof RangeError ? `larger than ${MAX_FILE_MB} MB, too large to draw here` : 'the file could not be unpacked');
    }
  }
  else data = await get(`https://www.ebi.ac.uk/pdbe/entry-files/download/${id.toLowerCase()}.cif`);
  if (!data) throw new Error('not found in the PDB');
  if (data.length > MAX_FILE_MB * MB) throw new Error(`larger than ${MAX_FILE_MB} MB`);
  return data;
}

// Downloads several entries, a few at a time. -> { got: [{ id, data }], failed: ['ID (why)'] }
async function downloadAll(list) {
  const got = [];
  const failed = [];
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const id = list[next++];
      try { got.push({ id, data: await download(id) }); } catch (err) {
        failed.push(`${id} (${err.name === 'TimeoutError' ? 'timed out' : err.code === 'ERR_BUFFER_TOO_LARGE' ? `larger than ${MAX_FILE_MB} MB` : err.message})`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, list.length) }, worker));
  got.sort((a, b) => list.indexOf(a.id) - list.indexOf(b.id));
  return { got, failed };
}

const TOOLS = [
  {
    key: 'fetch_structures',
    name: 'Download PDB entries',
    what: 'Lets the AI download coordinate files (mmCIF) of PDB entries by their PDB code from the RCSB PDB (or PDBe) into the chat, to read or analyse them with the other tools.',
    example: 'Download 4HHB and tell me which ligands it has.',
    sees: 'Public PDB files only, by their PDB code.',
    risk: 'makes new files',
    status: 'tested',
    definition: {
      name: 'fetch_structures',
      description: `Downloads the coordinate files (mmCIF) of up to ${MAX_FETCH} PDB entries into this chat, named <CODE>.cif, `
        + 'so that read_structure_file and run_python (files: ["<CODE>.cif"]) can use them. For images or a GIF of many entries use pdb_structure_images instead.',
      parameters: { type: 'object', properties: { ids: { type: 'array', items: { type: 'string' }, description: 'PDB codes, e.g. ["4HHB", "1LYZ"]' } }, required: ['ids'] }
    },
    labelFor: args => `Download PDB entries${Array.isArray(args.ids) ? `: ${args.ids.slice(0, 5).join(', ')}` : ''}`,
    run: async (args, ctx) => {
      const { storeData } = require('./fileTools'); // lazily: fileTools -> files -> sandboxTools
      const { got, failed } = await downloadAll(ids(args.ids, MAX_FETCH));
      const saved = [];
      for (const g of got) {
        try { saved.push((await storeData(ctx, `${g.id}.cif`, g.data)).name); } catch (err) { failed.push(`${g.id} (${err.message})`); }
      }
      return [saved.length ? `Downloaded into the chat: ${saved.join(', ')}.` : 'Nothing was downloaded.', failed.length ? `Not downloaded: ${failed.join('; ')}.` : '']
        .filter(Boolean).join('\n');
    }
  },
  {
    key: 'pdb_structure_images',
    name: 'Images and GIF of PDB entries',
    what: 'Lets the AI draw PDB entries (chain traces coloured by chain, ligands as dots, the PDB code on each image) as an animated GIF: one image per entry, or each entry turning. The GIF is given to the person in the chat.',
    example: 'Make a GIF of 1LYZ, 4HHB and 2PTC, one second each, with the PDB code on each image.',
    sees: 'Public PDB files only, by their PDB code; drawn in the isolated code sandbox.',
    risk: 'makes new files',
    status: 'tested',
    definition: {
      name: 'pdb_structure_images',
      description: `Draws PDB entries and gives the person an animated GIF (up to ${MAX_IMAGES} entries): each entry as a trace of its chains `
        + '(one colour per chain, ligands as dots) with its PDB code written on the image. mode "frames": one image per entry, shown for "seconds" each; '
        + 'mode "rotate": each entry turns once around, the turn taking "seconds". The PDB files are downloaded for you: give only the codes '
        + '(e.g. from entries_by_author). Use it for any request for pictures, a GIF or a movie of PDB structures.',
      parameters: {
        type: 'object',
        properties: {
          ids: { type: 'array', items: { type: 'string' }, description: 'PDB codes, in the order wanted' },
          mode: { type: 'string', enum: ['frames', 'rotate'], description: 'frames (default) or rotate' },
          seconds: { type: 'number', description: 'Seconds per image (frames) or per turn (rotate); default 1 (frames) or 4 (rotate)' },
          size: { type: 'integer', description: 'Image size in pixels, 240 to 800; default 480' },
          name: { type: 'string', description: 'File name of the GIF, e.g. my_structures.gif' }
        },
        required: ['ids']
      }
    },
    labelFor: args => `Images of PDB entries${Array.isArray(args.ids) ? ` (${args.ids.length})` : ''}`,
    maxResultChars: 6000,
    run: async (args, ctx) => {
      const list = ids(args.ids, MAX_IMAGES);
      const mode = args.mode === 'rotate' ? 'rotate' : 'frames';
      const seconds = Math.min(30, Math.max(0.1, Number(args.seconds) || (mode === 'rotate' ? 4 : 1)));
      // many images stay within the chat's image size limit (10 MB by default) at 400 px
      const size = Math.min(list.length > 100 ? 400 : 800, Math.max(240, Math.round(Number(args.size) || 480)));
      if (mode === 'rotate' && list.length > 12) throw new Error('mode "rotate" takes at most 12 entries (24 images each); use mode "frames" for more');
      let name = sandbox.safeName(String(args.name || 'pdb_structures.gif')).replace(/[^A-Za-z0-9._-]+/g, '_');
      if (!/\.gif$/i.test(name)) name = `${name.replace(/\.[A-Za-z0-9]{1,5}$/, '')}.gif`;
      const { got, failed } = await downloadAll(list);
      if (!got.length) throw new Error(`no entry could be downloaded: ${failed.join('; ')}`);
      const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'aipdb-'));
      try {
        await fsp.chmod(dir, 0o700);
        const inputs = [];
        for (const g of got) {
          const p = path.join(dir, `${g.id}.cif`);
          await fsp.writeFile(p, g.data, { mode: 0o600 });
          inputs.push({ name: `${g.id}.cif`, src: p });
        }
        const spec = path.join(dir, 'spec.json');
        await fsp.writeFile(spec, JSON.stringify({ mode, seconds, size, name, turn_frames: 24, entries: got.map(g => ({ id: g.id, file: `${g.id}.cif` })) }), { mode: 0o600 });
        inputs.push({ name: 'spec.json', src: spec });
        // Many entries take longer than an ordinary program: about 0.3 s each.
        const r = await sandbox.run({ code: SCRIPT, inputs, timeoutS: Math.min(240, 40 + Math.ceil(got.length * (mode === 'rotate' ? 6 : 0.4))) });
        let report = null;
        try { report = JSON.parse(r.stdout.trim().split('\n').pop()); } catch (err) { report = null; }
        if (!report || !report.file) {
          throw new Error(`the drawing failed${r.timedOut ? ' (time limit)' : ''}${r.stderr ? `: ${r.stderr.slice(-400)}` : ''}`);
        }
        const out = r.outputs.find(o => o.name === name) || r.outputs.find(o => /\.gif$/i.test(o.name));
        const { storeData } = require('./fileTools');
        const file = await storeData(ctx, out.name, out.data);
        const notDrawn = [...failed, ...report.failed];
        return [
          `Made ${file.name} (${(out.data.length / MB).toFixed(1)} MB, ${report.images} images, ${mode === 'rotate' ? `each entry turning in ${seconds} s` : `${seconds} s each`}) and gave it to the person; it is shown in the chat.`,
          `Drawn: ${report.done.join(', ')}.`,
          notDrawn.length ? `Not drawn: ${notDrawn.join('; ')}.` : ''
        ].filter(Boolean).join('\n');
      } finally {
        await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    }
  }
];

module.exports = { TOOLS, ids, download };
