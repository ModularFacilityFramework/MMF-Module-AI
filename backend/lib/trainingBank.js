// Training-data bank: the one intake for training examples (images with a label) from the
// facility's sources. It alone anonymises, validates, writes to disc and indexes in MFF.
//
// Sources: MFF modules (callModule / callModuleAsUser, routes/trainingBankRoutes.js, /external/training)
// and instrument apps through Nucleo (service token, /internal/training). Both send the same body.
//
// On disc: <root>/<area>/<task>/<id>/ with raw.png | raw.tif | raw.jpg (lossless, full bit depth;
// JPEG only when the source has nothing better), marked.jpg (for people) and meta.json (schema
// SCHEMA_VERSION, the same for every source). <id> is a random UUID. The root is the Setup setting
// "trainingBank.root". Frozen dataset versions: <root>/_datasets/<area>/<task>/v<N>/.
//
// Anonymisation, enforced here and nowhere else:
// - no project, sample, user, barcode or path: fields with such names are stripped (and named in the
//   answer), string values that look like a path, an e-mail, an address, a long number or a person
//   known to MFF are stripped, free text is not taken;
// - images are decoded and written again with no metadata (lib/training_image.py), and the areas a
//   source declares (burned-in text) are blanked in the raw and the marked image;
// - the source's own session key is never stored: it becomes a random-looking code (HMAC with a
//   secret kept in the database), the same for the same session, so examples of one session stay
//   together and train/test splits do not leak; the date is kept to the day.
const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { spawn } = require('child_process');
const { getSetting, setSetting } = require('./settings');

const SCHEMA_VERSION = 1;
const DEFAULT_ROOT = '/home/data/proc_1/training'; // BeeGFS proc_1; never bare /home/data (the server's root disc)
const ROOT_KEY = 'trainingBank.root';
const SECRET_KEY = 'trainingBank.secret';
const AREAS = ['mx', 'cryoem'];
// Which source app may send which tasks (area/task prefixes), and which MFF module speaks for it.
// Nucleo may relay any of them (the instrument path).
const SOURCES = {
  crystaleye: { modules: ['crystaleye'], tasks: ['mx/crystallisation'] },
  scouteum: { modules: ['scouteum'], tasks: ['mx/xray'] },
  temcontrol: { modules: ['temcontrol'], tasks: ['cryoem/alignment'] },
  cryoem: { modules: ['cryoem'], tasks: ['cryoem/processing'] }
};
const MODULE_CALLERS = [...new Set(Object.values(SOURCES).flatMap(s => s.modules))];
const KINDS = ['points', 'boxes', 'classes', 'values'];
const LABELLED_BY = ['auto', 'person', 'corrected'];
const STATUSES = ['unchecked', 'accepted', 'rejected'];
const TYPES = { 'image/png': 'png', 'image/tiff': 'tif', 'image/jpeg': 'jpg', 'application/x-mrc': 'mrc' };
const LIMITS = {
  fileBytes: 300 * 1024 * 1024, // one image
  inlineModule: 700 * 1024, // base64 "data" in a module call (core reads 1 MB of JSON)
  chunkModule: 512 * 1024, // bytes per upload chunk, module path
  chunkNucleo: 16 * 1024 * 1024, // bytes per upload chunk, Nucleo path (40 MB body)
  uploadMinutes: 60,
  points: 10000,
  boxes: 10000,
  classes: 50,
  values: 50,
  acquisitionKeys: 100,
  instrumentKeys: 20,
  blankAreas: 20,
  stringChars: 64
};

class BankError extends Error {
  constructor(status, code, message, retryAfter) { super(message); this.status = status; this.code = code; if (retryAfter) this.retryAfter = retryAfter; }
}
const bad = (code, message) => new BankError(400, code, message);

// --- anonymisation ---------------------------------------------------------------------------

// Words that name a project, a sample, a person, a barcode or a place on disc: a field whose name
// contains one is stripped. Names are split at camelCase, _ - . and digits.
const BANNED_WORDS = new Set(('project projects sample samples specimen protein construct compound ligand molecule '
  + 'user users username person people operator owner author creator pi group lab customer '
  + 'barcode barcodes path paths folder folders dir directory file files filename email mail login account '
  + 'proposal visit experiment title comment comments note notes description desc text remark remarks '
  + 'host hostname url uri address ip name names').split(' '));
const words = k => String(k).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter(Boolean);
const bannedKey = (k, allow = []) => words(k).some(w => BANNED_WORDS.has(w) && !allow.includes(w));
const KEY_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,47}$/;
const TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9 _.+-]{0,39}$/;

let people = { at: 0, list: [] };
// Usernames, "First Last" and e-mails of MFF's users (10 minutes): a value holding one is stripped.
async function knownPeople(coreApi) {
  if (Date.now() - people.at < 600000) return people.list;
  const users = typeof coreApi.listUsers === 'function' ? await coreApi.listUsers().catch(() => []) : [];
  const list = new Set();
  for (const u of users || []) {
    if (u.username && String(u.username).length >= 3) list.add(String(u.username).toLowerCase());
    const full = [u.first_name, u.last_name].filter(Boolean).join(' ').trim();
    if (full.includes(' ')) list.add(full.toLowerCase());
    if (u.email) list.add(String(u.email).toLowerCase());
  }
  people = { at: Date.now(), list: [...list] };
  return people.list;
}
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function unsafeString(v, known) {
  const s = String(v);
  if (s.length > LIMITS.stringChars) return 'longer than 64 characters (free text is not taken)';
  if (/^\/|^~|^[A-Za-z]:[\\/]|\\|[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/.test(s)) return 'looks like a path';
  if (/@|:\/\/|^www\./i.test(s)) return 'looks like an address';
  if (/\d{8,}/.test(s.replace(/[\s-]/g, ''))) return 'holds a long number (barcode?)';
  if (/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(s)) return 'holds a time (only the day is kept, in "date")';
  const low = s.toLowerCase();
  if (known.some(p => new RegExp(`(^|[^a-z0-9])${escapeRe(p)}([^a-z0-9]|$)`).test(low))) return 'names a person';
  return null;
}

// A flat object of settings or instrument facts: number, boolean, short string, {value, unit} or
// a short list of numbers. Unsafe fields are stripped and named in `stripped`.
function cleanFlat(obj, where, max, known, stripped, allow = []) {
  if (obj === undefined || obj === null) return {};
  if (typeof obj !== 'object' || Array.isArray(obj)) throw bad('bad_field', `${where} must be an object of name: value.`);
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!KEY_RE.test(k)) { stripped.push(`${where}.${String(k).slice(0, 48)} (name not allowed)`); continue; }
    if (bannedKey(k, allow)) { stripped.push(`${where}.${k} (may identify a project, sample, person or place)`); continue; }
    const why = checkValue(v, known);
    if (why) { stripped.push(`${where}.${k} (${why})`); continue; }
    if (Object.keys(out).length >= max) { stripped.push(`${where}.${k} (more than ${max} fields)`); continue; }
    out[k] = v;
  }
  return out;
}
function checkValue(v, known) {
  if (typeof v === 'number') return Number.isFinite(v) ? null : 'not a finite number';
  if (typeof v === 'boolean') return null;
  if (typeof v === 'string') return unsafeString(v, known);
  if (Array.isArray(v)) return v.length <= 16 && v.every(x => typeof x === 'number' && Number.isFinite(x)) ? null : 'a list may hold only up to 16 numbers';
  if (v && typeof v === 'object') {
    const keys = Object.keys(v);
    if (keys.every(k => k === 'value' || k === 'unit') && typeof v.value === 'number' && Number.isFinite(v.value)
      && (v.unit === undefined || (typeof v.unit === 'string' && /^[A-Za-z0-9 µÅ°%/^*.·-]{1,16}$/.test(v.unit)))) return null;
    return 'nested objects other than {value, unit} are not taken';
  }
  return 'not a number, true/false or short text';
}

function cleanToken(v, where, known) {
  if (typeof v !== 'string' || !TOKEN_RE.test(v)) throw bad('bad_label', `${where} must be a short name (letters, digits, space _ . + -, up to 40 characters).`);
  if (unsafeString(v, known)) throw bad('bad_label', `${where} names a person or holds text that is not allowed.`);
  return v;
}
const num = (v, where) => { if (typeof v !== 'number' || !Number.isFinite(v)) throw bad('bad_label', `${where} must be a number.`); return v; };

// The label, as data. Coordinates are in pixels of the raw image (origin top left, x to the right,
// y down); checked against the image size once it is read.
function cleanLabel(l, where, known) {
  if (!l || typeof l !== 'object' || Array.isArray(l)) throw bad('bad_label', `${where} is missing.`);
  if (!KINDS.includes(l.kind)) throw bad('bad_label', `${where}.kind must be one of: ${KINDS.join(', ')}.`);
  const out = { kind: l.kind };
  if (l.kind === 'points' || l.kind === 'boxes') {
    if (l.units !== undefined && l.units !== 'px') throw bad('bad_label', `${where}.units must be "px" (pixels of the raw image).`);
    out.units = 'px';
  }
  if (l.kind === 'points') {
    if (!Array.isArray(l.points) || !l.points.length || l.points.length > LIMITS.points) throw bad('bad_label', `${where}.points must hold 1 to ${LIMITS.points} points.`);
    out.points = l.points.map((p, i) => ({ x: num(p && p.x, `${where}.points[${i}].x`), y: num(p && p.y, `${where}.points[${i}].y`),
      ...(p.class !== undefined ? { class: cleanToken(p.class, `${where}.points[${i}].class`, known) } : {}) }));
  }
  if (l.kind === 'boxes') {
    if (!Array.isArray(l.boxes) || !l.boxes.length || l.boxes.length > LIMITS.boxes) throw bad('bad_label', `${where}.boxes must hold 1 to ${LIMITS.boxes} boxes.`);
    out.boxes = l.boxes.map((b, i) => {
      const box = { x: num(b && b.x, `${where}.boxes[${i}].x`), y: num(b.y, `${where}.boxes[${i}].y`), w: num(b.w, `${where}.boxes[${i}].w`), h: num(b.h, `${where}.boxes[${i}].h`) };
      if (box.w <= 0 || box.h <= 0) throw bad('bad_label', `${where}.boxes[${i}] must have a positive width and height.`);
      if (b.class !== undefined) box.class = cleanToken(b.class, `${where}.boxes[${i}].class`, known);
      return box;
    });
  }
  if (l.kind === 'classes') {
    const list = l.classes !== undefined ? l.classes : l.class !== undefined ? [l.class] : null;
    if (!Array.isArray(list) || !list.length || list.length > LIMITS.classes) throw bad('bad_label', `${where} needs "class" or "classes" (1 to ${LIMITS.classes} names).`);
    out.classes = [...new Set(list.map((c, i) => cleanToken(c, `${where}.classes[${i}]`, known)))];
  }
  if (l.values !== undefined || l.kind === 'values') {
    if (!l.values || typeof l.values !== 'object' || Array.isArray(l.values)) throw bad('bad_label', `${where}.values must be an object of name: number.`);
    const entries = Object.entries(l.values);
    if ((l.kind === 'values' && !entries.length) || entries.length > LIMITS.values) throw bad('bad_label', `${where}.values must hold 1 to ${LIMITS.values} numbers.`);
    out.values = {};
    for (const [k, v] of entries) {
      if (!KEY_RE.test(k) || bannedKey(k)) throw bad('bad_label', `${where}.values: the name "${String(k).slice(0, 48)}" is not allowed.`);
      out.values[k] = num(v, `${where}.values.${k}`);
    }
  }
  if (l.confidence !== undefined) {
    if (typeof l.confidence !== 'number' || l.confidence < 0 || l.confidence > 1) throw bad('bad_label', `${where}.confidence must be between 0 and 1.`);
    out.confidence = l.confidence;
  }
  return out;
}
function labelInside(l, w, h, where) {
  const inside = (x, y) => x >= 0 && y >= 0 && x <= w && y <= h;
  for (const [i, p] of (l.points || []).entries()) if (!inside(p.x, p.y)) throw bad('bad_label', `${where}.points[${i}] is outside the image (${w} x ${h} px).`);
  for (const [i, b] of (l.boxes || []).entries()) if (!inside(b.x, b.y) || !inside(b.x + b.w, b.y + b.h)) throw bad('bad_label', `${where}.boxes[${i}] is outside the image (${w} x ${h} px).`);
}

const TOP = ['schemaVersion', 'id', 'area', 'task', 'source', 'instrument', 'date', 'session', 'acquisition', 'label', 'labelledBy', 'autoLabel', 'raw', 'marked', 'blank'];

// The request body -> the clean example (no image yet) and the list of what was stripped.
async function cleanExample(coreApi, body, via, caller) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('bad_body', 'Send the example as a JSON object.');
  if (body.schemaVersion !== SCHEMA_VERSION) throw bad('bad_schema', `schemaVersion must be ${SCHEMA_VERSION}.`);
  const known = await knownPeople(coreApi);
  const stripped = Object.keys(body).filter(k => !TOP.includes(k)).map(k => `${String(k).slice(0, 48)} (not a field of the schema)`);
  const src = body.source || {};
  const app = String(src.app || '').toLowerCase();
  const source = SOURCES[app];
  if (!source) throw bad('bad_source', `source.app must be one of: ${Object.keys(SOURCES).join(', ')}.`);
  if (via === 'module' && !source.modules.includes(caller)) throw new BankError(403, 'caller', `Examples from ${app} come from the ${source.modules.join(' or ')} module or through Nucleo, not from the ${caller} module.`);
  const version = src.version === undefined ? null : String(src.version);
  if (version !== null && !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,31}$/.test(version)) throw bad('bad_source', 'source.version must be a version such as 1.4.2.');
  const area = String(body.area || '');
  const task = String(body.task || '');
  if (!AREAS.includes(area)) throw bad('bad_area', `area must be one of: ${AREAS.join(', ')}.`);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*(\/[a-z0-9]+(-[a-z0-9]+)*){0,2}$/.test(task) || task.length > 96) throw bad('bad_task', 'task is 1 to 3 parts of lower-case letters, digits and -, joined by /, for example "alignment/centering".');
  const full = `${area}/${task}`;
  if (!source.tasks.some(t => full === t || full.startsWith(`${t}/`))) throw bad('bad_task', `${app} may send only ${source.tasks.map(t => `${t}/...`).join(', ')}; not ${full}.`);
  let day;
  if (body.date === undefined) day = new Date().toISOString().slice(0, 10);
  else {
    const m = /^(\d{4}-\d{2}-\d{2})(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.exec(String(body.date));
    if (!m || Number.isNaN(Date.parse(m[1]))) throw bad('bad_date', 'date must be the day, YYYY-MM-DD.');
    day = m[1];
    if (Date.parse(day) > Date.now() + 86400000) throw bad('bad_date', 'date is in the future.');
  }
  if (typeof body.session !== 'string' || !body.session.trim() || body.session.length > 200) throw bad('bad_session', 'session is the source\'s own key of the session (1 to 200 characters); it is never stored, only a code made from it.');
  if (!LABELLED_BY.includes(body.labelledBy)) throw bad('bad_label', `labelledBy must be one of: ${LABELLED_BY.join(', ')}.`);
  const label = cleanLabel(body.label, 'label', known);
  let autoLabel = null;
  if (body.labelledBy === 'corrected') {
    autoLabel = cleanLabel(body.autoLabel, 'autoLabel', known);
  } else if (body.autoLabel !== undefined) stripped.push('autoLabel (only with labelledBy "corrected")');
  const blank = body.blank === undefined ? [] : body.blank;
  if (!Array.isArray(blank) || blank.length > LIMITS.blankAreas || !blank.every(r => r && ['x', 'y', 'w', 'h'].every(k => Number.isFinite(r[k]) && r[k] >= 0) && r.w > 0 && r.h > 0)) {
    throw bad('bad_blank', `blank is a list of up to ${LIMITS.blankAreas} areas {x, y, w, h} in pixels of the raw image.`);
  }
  return {
    clean: {
      area, task, app, version, day, sessionKey: body.session, label, labelledBy: body.labelledBy, autoLabel,
      instrument: cleanFlat(body.instrument, 'instrument', LIMITS.instrumentKeys, known, stripped, ['name']),
      acquisition: cleanFlat(body.acquisition, 'acquisition', LIMITS.acquisitionKeys, known, stripped),
      blank: blank.map(r => ({ x: r.x, y: r.y, w: r.w, h: r.h }))
    },
    stripped
  };
}

// The session code: HMAC of the caller, the app and the source's session key with the bank's secret.
async function sessionCode(pool, app, key) {
  let secret = await getSetting(pool, SECRET_KEY, null);
  if (!secret) {
    secret = crypto.randomBytes(32).toString('hex');
    await pool.query('INSERT IGNORE INTO ai_settings (setting_key, value_json) VALUES (?, ?)', [SECRET_KEY, JSON.stringify(secret)]);
    secret = await getSetting(pool, SECRET_KEY, secret);
  }
  return `S-${crypto.createHmac('sha256', secret).update(`${app}\n${key}`).digest('hex').slice(0, 16)}`;
}

// --- the root folder -------------------------------------------------------------------------

async function root(pool) {
  const r = await getSetting(pool, ROOT_KEY, DEFAULT_ROOT);
  return typeof r === 'string' && r ? r : DEFAULT_ROOT;
}
function checkRootText(r) {
  if (typeof r !== 'string' || !path.isAbsolute(r) || r.length > 200 || path.normalize(r) !== r.replace(/\/+$/, '') || r === '/') {
    throw bad('bad_root', 'The folder must be an absolute path such as /home/data/proc_1/training (not /, no .. or //).');
  }
  return r.replace(/\/+$/, '');
}
async function rootStatus(pool) {
  const r = await root(pool);
  const out = { root: r, default: DEFAULT_ROOT, exists: false, writable: false, freeBytes: null };
  try {
    const st = await fsp.stat(r);
    out.exists = st.isDirectory();
    await fsp.access(r, fs.constants.W_OK);
    out.writable = out.exists;
    const s = await fsp.statfs(r);
    out.freeBytes = Number(s.bavail) * Number(s.bsize);
  } catch (err) { /* reported as not existing or not writable */ }
  if (!out.exists) {
    try { await fsp.access(path.dirname(r), fs.constants.W_OK); out.canCreate = true; } catch (err) { out.canCreate = false; }
  }
  return out;
}
async function setRoot(pool, r, userId) {
  const clean = checkRootText(r);
  await fsp.mkdir(clean, { recursive: true, mode: 0o750 }).catch((err) => { throw new BankError(400, 'root_unusable', `The folder cannot be created (${err.code}).`); });
  await fsp.access(clean, fs.constants.W_OK).catch(() => { throw new BankError(400, 'root_unusable', 'The backend cannot write in this folder.'); });
  await setSetting(pool, ROOT_KEY, clean, userId);
  return rootStatus(pool);
}

// --- files in ---------------------------------------------------------------------------------

const magicType = (b) => {
  if (b.length >= 8 && b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length >= 4 && (b.slice(0, 4).equals(Buffer.from('II*\0', 'binary')) || b.slice(0, 4).equals(Buffer.from('MM\0*', 'binary')))) return 'image/tiff';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 1024 && b.slice(208, 211).toString('latin1') === 'MAP') return 'application/x-mrc';
  return null;
};
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const uploadsDir = r => path.join(r, '.uploads');
async function uploadsFolder(pool) {
  const dir = uploadsDir(await root(pool));
  await fsp.mkdir(dir, { recursive: true, mode: 0o750 });
  return dir;
}

async function startUpload(pool, via, caller, body) {
  const b = body || {};
  if (!Number.isInteger(b.bytes) || b.bytes < 1 || b.bytes > LIMITS.fileBytes) throw bad('bad_upload', `bytes must be the file size, 1 to ${LIMITS.fileBytes}.`);
  if (typeof b.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(b.sha256)) throw bad('bad_upload', 'sha256 must be the file\'s SHA-256 in lower-case hex.');
  if (!TYPES[b.type]) throw bad('bad_upload', `type must be one of: ${Object.keys(TYPES).join(', ')}.`);
  const r = await root(pool);
  await fsp.mkdir(uploadsDir(r), { recursive: true, mode: 0o750 });
  await sweepUploads(pool);
  const id = crypto.randomUUID();
  const file = path.join(uploadsDir(r), id);
  await fsp.writeFile(file, Buffer.alloc(0), { mode: 0o640 });
  await pool.query('INSERT INTO ai_tb_uploads (id, caller, bytes, sha256, type, path) VALUES (?, ?, ?, ?, ?, ?)', [id, caller, b.bytes, b.sha256, b.type, file]);
  return { upload: id, chunkBytes: via === 'nucleo' ? LIMITS.chunkNucleo : LIMITS.chunkModule, expiresInMinutes: LIMITS.uploadMinutes };
}
async function addChunk(pool, via, caller, id, body) {
  if (!UUID_RE.test(String(id))) throw new BankError(404, 'not_found', 'There is no such upload.');
  const [u] = await pool.query('SELECT * FROM ai_tb_uploads WHERE id = ? AND caller = ?', [id, caller]);
  if (!u) throw new BankError(404, 'not_found', 'There is no such upload (or it is older than an hour).');
  const b = body || {};
  if (b.index !== u.next_index) throw new BankError(409, 'bad_index', `The next chunk is number ${u.next_index}.`);
  if (typeof b.data !== 'string' || !b.data) throw bad('bad_chunk', 'data must be the chunk in base64.');
  const bytes = Buffer.from(b.data, 'base64');
  const most = via === 'nucleo' ? LIMITS.chunkNucleo : LIMITS.chunkModule;
  if (!bytes.length || bytes.length > most) throw bad('bad_chunk', `A chunk holds 1 to ${most} bytes.`);
  if (Number(u.received) + bytes.length > Number(u.bytes)) throw bad('bad_chunk', 'This chunk goes past the size given when the upload started.');
  await fsp.appendFile(u.path, bytes);
  const received = Number(u.received) + bytes.length;
  await pool.query('UPDATE ai_tb_uploads SET received = ?, next_index = next_index + 1 WHERE id = ?', [received, id]);
  return { upload: id, received, complete: received === Number(u.bytes) };
}
async function sweepUploads(pool) {
  const old = await pool.query('SELECT id, path FROM ai_tb_uploads WHERE created_at < NOW() - INTERVAL ? MINUTE', [LIMITS.uploadMinutes]);
  for (const u of old) {
    await fsp.rm(u.path, { force: true }).catch(() => {});
    await pool.query('DELETE FROM ai_tb_uploads WHERE id = ?', [u.id]);
  }
}
// A file of the example: {data: base64, type} or {upload, type}. Answers {bytes, type, upload?}.
async function fileOf(pool, via, caller, f, where, part) {
  if (part) { // a multipart part (Nucleo): its bytes are on disc already, its type from the meta or the part
    f = { type: (f && f.type) || part.type };
  }
  if (!f || typeof f !== 'object' || Array.isArray(f)) throw bad('bad_file', `${where} must be {data, type} or {upload, type}.`);
  if (!TYPES[f.type]) throw bad('bad_file', `${where}.type must be one of: ${Object.keys(TYPES).join(', ')}.`);
  let bytes;
  let upload = null;
  if (part) {
    bytes = await fsp.readFile(part.path);
  } else if (typeof f.data === 'string') {
    if (via === 'module' && f.data.length > LIMITS.inlineModule * 4 / 3 + 4) throw bad('too_large', `${where} is too large to send inline: use an upload (POST .../training/uploads).`);
    bytes = Buffer.from(f.data, 'base64');
  } else if (typeof f.upload === 'string' && UUID_RE.test(f.upload)) {
    const [u] = await pool.query('SELECT * FROM ai_tb_uploads WHERE id = ? AND caller = ?', [f.upload, caller]);
    if (!u) throw new BankError(404, 'not_found', `${where}: there is no such upload (or it is older than an hour).`);
    if (Number(u.received) !== Number(u.bytes)) throw bad('upload_incomplete', `${where}: the upload has ${u.received} of ${u.bytes} bytes.`);
    if (u.type !== f.type) throw bad('bad_file', `${where}: the upload was started as ${u.type}.`);
    bytes = await fsp.readFile(u.path);
    if (sha(bytes) !== u.sha256) throw bad('bad_upload', `${where}: the file does not match the SHA-256 given when the upload started.`);
    upload = u;
  } else throw bad('bad_file', `${where} must hold "data" (base64) or "upload" (an upload id).`);
  if (!bytes.length) throw bad('bad_file', `${where} is empty.`);
  if (bytes.length > LIMITS.fileBytes) throw new BankError(413, 'too_large', `${where} is larger than ${LIMITS.fileBytes} bytes.`);
  const real = magicType(bytes);
  if (real !== f.type) throw bad('bad_file', `${where} is not a ${f.type} file${real ? ` (it is ${real})` : ''}.`);
  return { bytes, type: f.type, upload };
}

// --- the image helper ----------------------------------------------------------------------------

const SCRIPT = path.join(__dirname, 'training_image.py');
// Examples are written at most INGEST.max at a time (one CPU core each for about 0.2 s), at low CPU
// priority, whatever the senders do, so a backfill never loads the MFF server (96 cores); more wait
// their turn, and past maxWaiting the answer is 503 busy with Retry-After (the senders pause).
// Previews for the page are not queued behind it.
const INGEST = { running: 0, waiting: [], max: 4, maxWaiting: 16, retryAfterS: 5 };
function ingestSlot() {
  if (INGEST.running < INGEST.max) { INGEST.running += 1; return Promise.resolve(); }
  if (INGEST.waiting.length >= INGEST.maxWaiting) return Promise.reject(new BankError(503, 'busy', `The bank is busy writing other examples: retry in ${INGEST.retryAfterS} s.`, INGEST.retryAfterS));
  return new Promise(resolve => INGEST.waiting.push(resolve));
}
function ingestDone() {
  const next = INGEST.waiting.shift();
  if (next) next(); else INGEST.running -= 1;
}
// The image step; ingest jobs wait for a slot first (the wait is given back as waitMs).
async function py(job, timeoutMs = 180000) {
  if (job.mode !== 'ingest') return runPy(job, timeoutMs);
  const t0 = Date.now();
  await ingestSlot();
  const waitMs = Date.now() - t0;
  try { return { ...(await runPy(job, timeoutMs)), waitMs }; } finally { ingestDone(); }
}
function runPy(job, timeoutMs) {
  return new Promise((resolve, reject) => {
    const p = job.mode === 'ingest' || job.mode === 'remark'
      ? spawn('nice', ['-n', '10', 'python3', '-I', SCRIPT], { stdio: ['pipe', 'pipe', 'pipe'] })
      : spawn('python3', ['-I', SCRIPT], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const t = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { if (err.length < 4000) err += d; });
    p.on('error', (e) => { clearTimeout(t); reject(new BankError(500, 'image_tool', `The image tool could not start (${e.code}).`)); });
    p.on('close', (code) => {
      clearTimeout(t);
      let r;
      try { r = JSON.parse(out); } catch (e) {
        console.error(`[ai] training image tool failed (exit ${code}): ${err.slice(0, 500)}`);
        reject(new BankError(500, 'image_tool', 'The image could not be processed.'));
        return;
      }
      if (r.error) reject(bad('bad_image', r.error)); else resolve(r);
    });
    p.stdin.end(JSON.stringify(job));
  });
}

// --- cryoEM pictures from before cryoEM 0.1.174 ------------------------------------------------------
// cryoEM before 0.1.174 drew its marked pictures clipped at mean +- 3 SD (the inside of a particle pure white).
// The bank draws them again from the raw image with cryoEM 0.1.174's recipe (0.5-99.5 % stretch, doubled
// when 160 px wide or less, a 6 px-per-step frame outside: green for selected/accepted, red for rejected):
// at intake, and once for the examples already in the bank. Labels and raw images are not touched.
const REMARK = { app: 'cryoem', below: '0.1.174', batch: 50, key: 'trainingBank.remarkCryoem0174' };
const FRAME = { selected: [22, 163, 74], accepted: [22, 163, 74], kept: [22, 163, 74], rejected: [220, 38, 38] };
// true when version is below the given one (numbers compared part by part); a missing version counts as below
function versionBelow(version, than) {
  if (version === null || version === undefined || version === '') return true;
  const a = String(version).split(/[.+-]/).map(x => parseInt(x, 10));
  const b = String(than).split('.').map(x => parseInt(x, 10));
  for (let i = 0; i < b.length; i++) {
    const x = Number.isFinite(a[i]) ? a[i] : 0;
    if (x !== b[i]) return x < b[i];
  }
  return false;
}
// The frame colour for a cryoEM example's label, or null (no redraw) for another source, a newer cryoEM or another label.
function remarkFrame(app, version, label) {
  if (app !== REMARK.app || !versionBelow(version, REMARK.below)) return null;
  const cls = label && label.kind === 'classes' && Array.isArray(label.classes) && label.classes.length === 1 ? label.classes[0] : null;
  return cls && FRAME[cls] ? FRAME[cls] : null;
}
// The pass over the bank: every cryoEM example from before 0.1.174 whose marked.jpg the bank has not drawn yet.
// marked.jpg and meta.json are replaced by rename, so frozen dataset versions (hard links) keep their pictures.
// Answers and stores {redrawn, already, skipped, failed, examples, at}; it runs again at each start-up and finds
// nothing left after the first full pass.
async function remarkOld(pool) {
  const t0 = Date.now();
  const counts = { examples: 0, redrawn: 0, already: 0, skipped: 0, failed: 0 };
  const rows = await pool.query('SELECT id, source_version, raw_file, raw_type, folder FROM ai_tb_examples WHERE source_app = ?', [REMARK.app]);
  const todo = [];
  for (const r of rows) {
    if (!versionBelow(r.source_version, REMARK.below)) continue;
    counts.examples += 1;
    let meta;
    try { meta = JSON.parse(await fsp.readFile(path.join(r.folder, 'meta.json'), 'utf8')); } catch (err) { counts.failed += 1; continue; }
    if (meta.image && meta.image.remarked) { counts.already += 1; continue; }
    const frame = remarkFrame(REMARK.app, r.source_version, meta.label);
    if (!frame) { counts.skipped += 1; continue; }
    todo.push({ r, meta, frame });
  }
  for (let i = 0; i < todo.length; i += REMARK.batch) {
    const part = todo.slice(i, i + REMARK.batch);
    let res;
    try {
      res = await runPy({ mode: 'remark', items: part.map(x => ({ raw: path.join(x.r.folder, x.r.raw_file), rawType: x.r.raw_type, frame: x.frame, out: path.join(x.r.folder, 'marked.jpg.new') })) }, 600000);
    } catch (err) {
      counts.failed += part.length;
      console.error(`[ai] training bank: cryoEM pictures not redrawn (${err.message})`);
      continue;
    }
    for (let k = 0; k < part.length; k++) {
      const { r, meta } = part[k];
      const out = res.items && res.items[k];
      if (!out || !out.ok) { counts.failed += 1; await fsp.rm(path.join(r.folder, 'marked.jpg.new'), { force: true }).catch(() => {}); continue; }
      try {
        await fsp.rename(path.join(r.folder, 'marked.jpg.new'), path.join(r.folder, 'marked.jpg'));
        meta.image.marked = { file: 'marked.jpg', width: out.width, height: out.height };
        meta.image.markedBy = 'bank';
        meta.image.remarked = { by: 'bank', recipe: 'cryoEM 0.1.174', was: 'clipped picture from the source', date: new Date().toISOString().slice(0, 10) };
        const file = path.join(r.folder, 'meta.json');
        await fsp.writeFile(`${file}.new`, `${JSON.stringify(meta, null, 2)}\n`, { mode: 0o640 });
        await fsp.rename(`${file}.new`, file);
        counts.redrawn += 1;
      } catch (err) { counts.failed += 1; }
    }
  }
  const result = { ...counts, seconds: Math.round((Date.now() - t0) / 1000), at: new Date().toISOString() };
  const before = await getSetting(pool, REMARK.key, null);
  result.redrawnInAll = (before && before.redrawnInAll ? before.redrawnInAll : 0) + counts.redrawn;
  await setSetting(pool, REMARK.key, result, null);
  return result;
}

// --- the writer ---------------------------------------------------------------------------------

// parts: multipart files from Nucleo, {raw: {path, type}, marked?: {path, type}}, instead of body.raw / body.marked.
async function addExample(coreApi, via, caller, body, parts = {}) {
  const t0 = Date.now();
  const tm = {}; // where the time goes, in ms, given back in every answer (timing_ms)
  const lap = (k, since) => { tm[k] = (tm[k] || 0) + (Date.now() - since); return Date.now(); };
  let t = t0;
  const done = (r) => { r.body.timing_ms = { total: Date.now() - t0, ...tm }; return r; };
  const pool = coreApi.pool;
  const { clean, stripped } = await cleanExample(coreApi, body, via, caller);
  // The sender's own id (a random UUID): a resend with it is the same example.
  const given = body.id === undefined ? null : String(body.id).toLowerCase();
  if (given !== null && !UUID_RE.test(given)) throw bad('bad_id', 'id must be a random UUID (or left out).');
  const raw = await fileOf(pool, via, caller, body.raw, 'raw', parts.raw);
  const marked = (body.marked === undefined || body.marked === null) && !parts.marked ? null : await fileOf(pool, via, caller, body.marked, 'marked', parts.marked);
  if (marked && !['image/png', 'image/jpeg'].includes(marked.type)) throw bad('bad_file', 'marked must be a PNG or JPEG.');
  // The same image with the same label from the same source is the same example (sent again).
  const inputSha = crypto.createHash('sha256').update(raw.bytes).update(JSON.stringify([clean.label, clean.autoLabel])).digest('hex');
  const [dup] = await pool.query('SELECT id, session_code FROM ai_tb_examples WHERE caller = ? AND area = ? AND task = ? AND input_sha256 = ?', [caller, clean.area, clean.task, inputSha]);
  t = lap('checks', t);
  if (dup && (!given || dup.id === given)) return done({ status: 200, body: { id: dup.id, area: clean.area, task: clean.task, session: dup.session_code, duplicate: true, stripped } });
  // A correction: the same image and label, sent before without the program's own answer, now as "corrected" with it.
  // The example keeps its id, files, label and review; its labelledBy and autoLabel are set in meta.json and the index.
  if (!dup && clean.labelledBy === 'corrected' && clean.autoLabel) {
    const bareSha = crypto.createHash('sha256').update(raw.bytes).update(JSON.stringify([clean.label, undefined])).digest('hex');
    const [old] = await pool.query('SELECT id, session_code, folder, labelled_by FROM ai_tb_examples WHERE caller = ? AND area = ? AND task = ? AND input_sha256 = ?', [caller, clean.area, clean.task, bareSha]);
    if (old) {
      const was = old.labelled_by;
      const file = path.join(old.folder, 'meta.json');
      const meta = JSON.parse(await fsp.readFile(file, 'utf8'));
      meta.labelledBy = 'corrected';
      meta.autoLabel = clean.autoLabel;
      await fsp.writeFile(`${file}.new`, `${JSON.stringify(meta, null, 2)}\n`, { mode: 0o640 });
      await fsp.rename(`${file}.new`, file);
      await pool.query('UPDATE ai_tb_examples SET labelled_by = ?, input_sha256 = ? WHERE id = ?', ['corrected', inputSha, old.id]);
      return done({ status: 200, body: { id: old.id, area: clean.area, task: clean.task, session: old.session_code, corrected: true, was, stripped } });
    }
  }
  if (given) {
    const [same] = await pool.query('SELECT id FROM ai_tb_examples WHERE id = ?', [given]);
    if (same || dup) throw new BankError(409, 'conflict', dup ? 'This image and label are already in the bank under another id.' : 'An example with this id and other content is already in the bank.');
  }
  const r = await root(pool);
  const id = given || crypto.randomUUID();
  const dir = path.join(r, clean.area, ...clean.task.split('/'), id);
  t = lap('checks', t);
  await fsp.mkdir(dir, { recursive: true, mode: 0o750 }).catch((err) => { throw new BankError(503, 'root_unusable', `The training-data folder cannot be written (${err.code}); see Setup -> Training bank.`); });
  // The incoming files wait on the server's local disc (private, removed at once), not in the bank's folder,
  // so the bank's file system only gets the finished files.
  let work = null;
  try {
    work = await fsp.mkdtemp(path.join(require('os').tmpdir(), 'mff-ai-bank-'));
    const inRaw = path.join(work, 'in-raw');
    await fsp.writeFile(inRaw, raw.bytes, { mode: 0o600 });
    let inMarked = null;
    if (marked) { inMarked = path.join(work, 'in-marked'); await fsp.writeFile(inMarked, marked.bytes, { mode: 0o600 }); }
    t = lap('files', t);
    // A cryoEM picture from before cryoEM 0.1.174: its marked picture is drawn here from the raw (the source's was clipped).
    const frame = remarkFrame(clean.app, clean.version, clean.label);
    const img = await py({ mode: 'ingest', raw: inRaw, rawType: raw.type, marked: frame ? null : inMarked, markedType: marked && marked.type, frame, blank: clean.blank, label: clean.label, outDir: dir });
    tm.queue = img.waitMs;
    t = lap('image', t + img.waitMs);
    await fsp.rm(work, { recursive: true, force: true });
    labelInside(clean.label, img.raw.width, img.raw.height, 'label');
    if (clean.autoLabel) labelInside(clean.autoLabel, img.raw.width, img.raw.height, 'autoLabel');
    const rawFile = path.join(dir, img.raw.file);
    const rawBytes = await fsp.readFile(rawFile);
    t = lap('files', t);
    const session = await sessionCode(pool, clean.app, clean.sessionKey);
    t = lap('db', t);
    const meta = {
      schemaVersion: SCHEMA_VERSION,
      id,
      area: clean.area,
      task: clean.task,
      source: { app: clean.app, version: clean.version, via },
      instrument: clean.instrument,
      date: clean.day,
      session,
      acquisition: clean.acquisition,
      image: {
        raw: { ...img.raw, bytes: rawBytes.length, sha256: sha(rawBytes) },
        marked: img.marked,
        blankedAreas: clean.blank.length,
        markedBy: marked && !frame ? 'source' : 'bank',
        ...(frame ? { remarked: { by: 'bank', recipe: 'cryoEM 0.1.174', was: marked ? 'clipped picture from the source' : 'none sent', date: new Date().toISOString().slice(0, 10) } } : {})
      },
      label: clean.label,
      labelledBy: clean.labelledBy,
      autoLabel: clean.autoLabel,
      review: { status: 'unchecked', date: null }
    };
    await fsp.writeFile(path.join(dir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`, { mode: 0o640 });
    t = lap('files', t);
    const classes = clean.label.classes || [...new Set([...(clean.label.points || []), ...(clean.label.boxes || [])].map(x => x.class).filter(Boolean))];
    await pool.query(`INSERT INTO ai_tb_examples (id, schema_version, area, task, source_app, source_version, via, caller, instrument, session_code, day,
      label_kind, label_classes, labelled_by, raw_file, raw_type, width, height, channels, bit_depth, dtype, raw_bytes, raw_sha256, input_sha256, stripped_json, folder)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, SCHEMA_VERSION, clean.area, clean.task, clean.app, clean.version, via, caller, clean.instrument.name ? String(clean.instrument.name) : null, session, clean.day,
      clean.label.kind, classes.length ? classes.join(',').slice(0, 255) : null, clean.labelledBy, img.raw.file, img.raw.type, img.raw.width, img.raw.height,
      img.raw.channels, img.raw.bitDepth, img.raw.dtype, rawBytes.length, meta.image.raw.sha256, inputSha, stripped.length ? JSON.stringify(stripped) : null, dir]);
    for (const f of [raw, marked]) {
      if (f && f.upload) {
        await fsp.rm(f.upload.path, { force: true }).catch(() => {});
        await pool.query('DELETE FROM ai_tb_uploads WHERE id = ?', [f.upload.id]);
      }
    }
    lap('db', t);
    return done({ status: 201, body: { id, area: clean.area, task: clean.task, session, stripped, files: [img.raw.file, 'marked.jpg', 'meta.json'] } });
  } catch (err) {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    throw err;
  } finally {
    if (work) await fsp.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

async function exampleStatus(pool, caller, id) {
  if (!UUID_RE.test(String(id))) throw new BankError(404, 'not_found', 'There is no such example.');
  const [e] = await pool.query('SELECT id, area, task, session_code, status, created_at FROM ai_tb_examples WHERE id = ? AND caller = ?', [id, caller]);
  if (!e) throw new BankError(404, 'not_found', 'There is no such example from this source.');
  return { id: e.id, area: e.area, task: e.task, session: e.session_code, status: e.status };
}

function describe(via) {
  return {
    schemaVersion: SCHEMA_VERSION,
    areas: AREAS,
    sources: Object.fromEntries(Object.entries(SOURCES).map(([k, v]) => [k, { modules: v.modules, tasks: v.tasks.map(t => `${t}/...`) }])),
    labelKinds: KINDS,
    labelledBy: LABELLED_BY,
    fileTypes: Object.keys(TYPES),
    limits: { ...LIMITS, chunkBytes: via === 'nucleo' ? LIMITS.chunkNucleo : LIMITS.chunkModule, inlineBytes: via === 'nucleo' ? null : LIMITS.inlineModule }
  };
}

// --- the page: counts, review --------------------------------------------------------------------

async function summary(pool) {
  const rows = await pool.query(`SELECT area, task, status, COUNT(*) AS n, COUNT(DISTINCT session_code) AS sessions
    FROM ai_tb_examples GROUP BY area, task, status`);
  const byTask = new Map();
  for (const r of rows) {
    const k = `${r.area}/${r.task}`;
    const t = byTask.get(k) || { area: r.area, task: r.task, total: 0, unchecked: 0, uncheckedAuto: 0, accepted: 0, rejected: 0, sessions: 0 };
    t[r.status] = Number(r.n);
    t.total += Number(r.n);
    t.sessions = Math.max(t.sessions, Number(r.sessions));
    byTask.set(k, t);
  }
  const autos = await pool.query(`SELECT area, task, COUNT(*) AS n FROM ai_tb_examples WHERE status = 'unchecked' AND labelled_by = 'auto' GROUP BY area, task`);
  for (const a of autos) { const t = byTask.get(`${a.area}/${a.task}`); if (t) t.uncheckedAuto = Number(a.n); }
  const sessions = await pool.query('SELECT area, task, COUNT(DISTINCT session_code) AS s FROM ai_tb_examples GROUP BY area, task');
  for (const s of sessions) { const t = byTask.get(`${s.area}/${s.task}`); if (t) t.sessions = Number(s.s); }
  return { tasks: [...byTask.values()], sources: describe('module').sources, ...(await rootStatus(pool)) };
}

const ROW = 'id, area, task, source_app, source_version, via, instrument, session_code, day, label_kind, label_classes, labelled_by, raw_type, width, height, channels, bit_depth, dtype, raw_bytes, status, reviewed_at, created_at';
async function list(pool, q) {
  const where = [];
  const args = [];
  if (AREAS.includes(q.area)) { where.push('area = ?'); args.push(q.area); }
  if (typeof q.task === 'string' && /^[a-z0-9/-]{1,96}$/.test(q.task)) { where.push('task = ?'); args.push(q.task); }
  if (STATUSES.includes(q.status)) { where.push('status = ?'); args.push(q.status); }
  if (SOURCES[q.source]) { where.push('source_app = ?'); args.push(q.source); }
  if (LABELLED_BY.includes(q.labelledBy)) { where.push('labelled_by = ?'); args.push(q.labelledBy); }
  if (typeof q.session === 'string' && /^S-[0-9a-f]{16}$/.test(q.session)) { where.push('session_code = ?'); args.push(q.session); }
  const limit = Math.min(1000, Math.max(1, Number(q.limit) || 500));
  const rows = await pool.query(`SELECT ${ROW} FROM ai_tb_examples ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT ${limit + 1}`, args);
  return { examples: rows.slice(0, limit).map(plain), more: rows.length > limit };
}
const plain = r => ({ ...r, raw_bytes: Number(r.raw_bytes), width: Number(r.width), height: Number(r.height), channels: Number(r.channels), bit_depth: Number(r.bit_depth) });

async function getRow(pool, id) {
  if (!UUID_RE.test(String(id))) throw new BankError(404, 'not_found', 'There is no such example.');
  const [e] = await pool.query(`SELECT ${ROW}, folder, raw_file, stripped_json, review_note FROM ai_tb_examples WHERE id = ?`, [id]);
  if (!e) throw new BankError(404, 'not_found', 'There is no such example.');
  return e;
}
async function getExample(pool, id) {
  const e = await getRow(pool, id);
  const meta = JSON.parse(await fsp.readFile(path.join(e.folder, 'meta.json'), 'utf8').catch(() => 'null'));
  const { folder, stripped_json: s, ...row } = e;
  return { example: { ...plain(row), stripped: s ? JSON.parse(s) : [] }, meta, missing: !meta };
}
async function image(pool, id, which) {
  const e = await getRow(pool, id);
  if (which === 'marked') return { type: 'image/jpeg', bytes: await fsp.readFile(path.join(e.folder, 'marked.jpg')) };
  const r = await py({ mode: 'preview', file: path.join(e.folder, e.raw_file), max: 1600 }, 60000);
  return { type: 'image/png', bytes: Buffer.from(r.png, 'base64') };
}
// Accept, reject or put back to unchecked. The reviewer is kept in MFF's table only, never on disc.
async function review(pool, id, status, note, userId) {
  if (!STATUSES.includes(status)) throw bad('bad_status', `status must be one of: ${STATUSES.join(', ')}.`);
  const e = await getRow(pool, id);
  const text = typeof note === 'string' && note.trim() ? note.trim().slice(0, 500) : null;
  await pool.query('UPDATE ai_tb_examples SET status = ?, review_note = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?',
    [status, text, status === 'unchecked' ? null : userId, status === 'unchecked' ? null : new Date(), id]);
  const file = path.join(e.folder, 'meta.json');
  const meta = JSON.parse(await fsp.readFile(file, 'utf8'));
  meta.review = { status, date: status === 'unchecked' ? null : new Date().toISOString().slice(0, 10) };
  await fsp.writeFile(`${file}.new`, `${JSON.stringify(meta, null, 2)}\n`, { mode: 0o640 });
  await fsp.rename(`${file}.new`, file);
  return { id, status };
}

// --- frozen dataset versions ------------------------------------------------------------------------

// Train / validation / test by session code (80 / 10 / 10): all examples of one session fall in one split.
function splitOf(code) {
  const v = parseInt(sha(code).slice(0, 8), 16) / 0x100000000;
  return v < 0.8 ? 'train' : v < 0.9 ? 'val' : 'test';
}
const FORMAT = { points: 'coco', boxes: 'coco', classes: 'classes', values: 'jsonl' };
async function linkOrCopy(src, dst) {
  await fsp.mkdir(path.dirname(dst), { recursive: true });
  try { await fsp.link(src, dst); } catch (err) { await fsp.copyFile(src, dst); }
}
async function freezeTree(dir) {
  for (const ent of await fsp.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) await freezeTree(p); else await fsp.chmod(p, 0o444).catch(() => {});
  }
  await fsp.chmod(dir, 0o555).catch(() => {});
}

async function listDatasets(pool) {
  const rows = await pool.query('SELECT id, area, task, version, kind, format, examples, unreviewed_auto, sessions, train, val, test, note, created_at FROM ai_tb_datasets ORDER BY created_at DESC');
  return rows.map(r => ({ ...r, id: Number(r.id), version: Number(r.version), examples: Number(r.examples), unreviewed_auto: Number(r.unreviewed_auto || 0), sessions: Number(r.sessions), train: Number(r.train), val: Number(r.val), test: Number(r.test) }));
}

async function makeDataset(pool, body, userId) {
  const b = body || {};
  if (!AREAS.includes(b.area) || typeof b.task !== 'string' || !/^[a-z0-9/-]{1,96}$/.test(b.task)) throw bad('bad_task', 'Choose the area and task.');
  // Accepted examples always; unreviewed automatic labels only when asked (off by default); rejected never.
  const includeAuto = b.includeUnreviewedAuto === true;
  const rows = await pool.query(`SELECT id, session_code, label_kind, labelled_by, status, folder, raw_file, width, height FROM ai_tb_examples
    WHERE area = ? AND task = ? AND (status = 'accepted'${includeAuto ? " OR (status = 'unchecked' AND labelled_by = 'auto')" : ''}) ORDER BY created_at`, [b.area, b.task]);
  if (!rows.length) throw bad('empty', includeAuto ? 'There are no accepted or unreviewed automatic examples for this task.' : 'There are no accepted examples for this task.');
  const kinds = [...new Set(rows.map(r => r.label_kind))];
  const kind = KINDS.includes(b.kind) ? b.kind : kinds.length === 1 ? kinds[0] : null;
  if (!kind) throw bad('mixed_kinds', `This task holds labels of several kinds (${kinds.join(', ')}): choose one.`);
  const use = rows.filter(r => r.label_kind === kind);
  if (!use.length) throw bad('empty', `There are no ${includeAuto ? 'accepted or unreviewed automatic' : 'accepted'} ${kind} examples for this task.`);
  const unreviewed = use.filter(e => e.status !== 'accepted').length;
  // Each example's labelledBy and review status go with it in every format, so training can weight or filter them.
  const tag = e => ({ labelledBy: e.labelled_by, review: e.status });
  const note = typeof b.note === 'string' && b.note.trim() ? b.note.trim().slice(0, 500) : null;
  const [{ v }] = await pool.query('SELECT COALESCE(MAX(version), 0) + 1 AS v FROM ai_tb_datasets WHERE area = ? AND task = ?', [b.area, b.task]);
  const version = Number(v);
  const r = await root(pool);
  const dir = path.join(r, '_datasets', b.area, ...b.task.split('/'), `v${version}`);
  await fsp.mkdir(dir, { recursive: true, mode: 0o750 });
  try {
    const splits = { train: [], val: [], test: [] };
    const metas = [];
    for (const e of use) {
      const meta = JSON.parse(await fsp.readFile(path.join(e.folder, 'meta.json'), 'utf8'));
      const split = splitOf(e.session_code);
      splits[split].push(e.id);
      const ex = path.join(dir, 'examples', e.id);
      await linkOrCopy(path.join(e.folder, e.raw_file), path.join(ex, e.raw_file));
      await linkOrCopy(path.join(e.folder, 'marked.jpg'), path.join(ex, 'marked.jpg'));
      await fsp.writeFile(path.join(ex, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`);
      metas.push({ e, meta, split, file: `examples/${e.id}/${e.raw_file}` });
    }
    const format = FORMAT[kind];
    if (format === 'coco') {
      const names = [...new Set(metas.flatMap(m => [...(m.meta.label.points || []), ...(m.meta.label.boxes || [])].map(x => x.class || 'target')))].sort();
      const categories = names.map((name, i) => ({ id: i + 1, name, ...(kind === 'points' ? { keypoints: ['point'], skeleton: [] } : {}) }));
      const cat = Object.fromEntries(categories.map(c => [c.name, c.id]));
      for (const s of Object.keys(splits)) {
        const images = [];
        const annotations = [];
        metas.filter(m => m.split === s).forEach((m, i) => {
          images.push({ id: i + 1, file_name: m.file, width: m.meta.image.raw.width, height: m.meta.image.raw.height, example: m.e.id, session: m.e.session_code, ...tag(m.e) });
          for (const p of m.meta.label.points || []) annotations.push({ id: annotations.length + 1, image_id: i + 1, category_id: cat[p.class || 'target'], keypoints: [p.x, p.y, 2], num_keypoints: 1, bbox: [p.x, p.y, 0, 0], area: 0, iscrowd: 0 });
          for (const x of m.meta.label.boxes || []) annotations.push({ id: annotations.length + 1, image_id: i + 1, category_id: cat[x.class || 'target'], bbox: [x.x, x.y, x.w, x.h], area: x.w * x.h, iscrowd: 0 });
        });
        await fsp.writeFile(path.join(dir, `annotations_${s}.json`), JSON.stringify({ info: { description: `${b.area}/${b.task} v${version}`, version: String(version), date_created: new Date().toISOString().slice(0, 10) }, images, annotations, categories }));
      }
    } else if (format === 'classes') {
      for (const m of metas) for (const c of m.meta.label.classes) await linkOrCopy(path.join(m.e.folder, m.e.raw_file), path.join(dir, m.split, c.replace(/[^A-Za-z0-9_.+-]/g, '_'), `${m.e.id}${path.extname(m.e.raw_file)}`));
    } else {
      for (const s of Object.keys(splits)) {
        await fsp.writeFile(path.join(dir, `${s}.jsonl`), metas.filter(m => m.split === s).map(m => JSON.stringify({ file: m.file, example: m.e.id, session: m.e.session_code, ...tag(m.e), values: m.meta.label.values })).join('\n') + (splits[s].length ? '\n' : ''));
      }
    }
    // One line per example in every format: its split, labelledBy and review status.
    await fsp.writeFile(path.join(dir, 'examples.jsonl'), metas.map(m => JSON.stringify({ example: m.e.id, file: m.file, split: m.split, session: m.e.session_code, ...tag(m.e), ...(m.meta.label.classes ? { classes: m.meta.label.classes } : {}) })).join('\n') + '\n');
    const sessions = new Set(use.map(e => e.session_code)).size;
    const manifest = { schemaVersion: SCHEMA_VERSION, area: b.area, task: b.task, version, created: new Date().toISOString().slice(0, 10), kind, format,
      split: 'by session code: 80 % train, 10 % val, 10 % test', examples: use.length, sessions,
      includeUnreviewedAuto: includeAuto, accepted: use.length - unreviewed, unreviewedAuto: unreviewed,
      counts: { train: splits.train.length, val: splits.val.length, test: splits.test.length }, splits, note };
    await fsp.writeFile(path.join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    const res = await pool.query(`INSERT INTO ai_tb_datasets (area, task, version, kind, format, examples, unreviewed_auto, sessions, train, val, test, folder, note, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [b.area, b.task, version, kind, format, use.length, unreviewed, sessions, splits.train.length, splits.val.length, splits.test.length, dir, note, userId]);
    const dsId = Number(res.insertId);
    for (const s of Object.keys(splits)) for (const id of splits[s]) await pool.query('INSERT INTO ai_tb_dataset_examples (dataset_id, example_id, split) VALUES (?, ?, ?)', [dsId, id, s]);
    await freezeTree(dir);
    return { id: dsId, area: b.area, task: b.task, version, kind, format, examples: use.length, unreviewedAuto: unreviewed, sessions, ...manifest.counts, folder: dir };
  } catch (err) {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}
async function datasetFolder(pool, id) {
  const [d] = await pool.query('SELECT folder FROM ai_tb_datasets WHERE id = ?', [Number(id)]);
  if (!d) throw new BankError(404, 'not_found', 'There is no such dataset version.');
  return d.folder;
}

module.exports = {
  SCHEMA_VERSION, AREAS, SOURCES, MODULE_CALLERS, KINDS, LABELLED_BY, STATUSES, LIMITS, BankError,
  cleanExample, startUpload, addChunk, addExample, uploadsFolder, exampleStatus, describe,
  remarkOld, remarkFrame, versionBelow,
  rootStatus, setRoot, summary, list, getExample, image, review, listDatasets, makeDataset, datasetFolder, splitOf
};
