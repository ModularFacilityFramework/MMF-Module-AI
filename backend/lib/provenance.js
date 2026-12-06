// Which microscope and which camera recorded a dataset: an evidence ladder with cross-checks, decided here in
// the backend from the records the CryoEM module reads (cryoem's /external/microscope-evidence) and the facility's
// microscopes (cryoem's MICROSCOPES setting). The model only reports the result.
//
// 1. Confirmed: the per-movie EPU XML names the instrument (InstrumentModel / InstrumentID) or the camera
//    (DetectorCommercialName, camera Name).
// 2. Inferred, when that is missing: indirect clues narrow the candidates, strongest first - the voltage (a
//    microscope runs at its own voltages), the image size of the movies (a camera's sensor size), the gain file
//    type, the EPU version, the pixel size against the sizes seen on each microscope, the collection document
//    next to the data, then names (folder, place) as weak hints. A clue that more than one microscope or camera
//    can produce only narrows the candidates (a Falcon also writes TIFF and MRC: TIFF says nothing alone).
// 3. Every clue is checked against the result; a clue that contradicts it is reported, never dropped silently.
//    "Cannot tell" only when the clues leave more than one candidate, and the candidates are listed.

// Public camera specifications (movie frame sizes in counting and, where it exists, super-resolution mode, and
// the formats each camera writes). Sizes seen in the facility's own data (MICROSCOPES cameras[].readout) are added.
const CAMERAS = [
  { model: 'Falcon C', maker: 'Thermo Fisher', sizes: ['2048x2048'], formats: ['EER', 'TIFF', 'MRC'] },
  { model: 'Falcon 4', maker: 'Thermo Fisher', sizes: ['4096x4096'], formats: ['EER', 'TIFF', 'MRC'] },
  { model: 'Falcon 4i', maker: 'Thermo Fisher', sizes: ['4096x4096'], formats: ['EER', 'TIFF', 'MRC'] },
  { model: 'Falcon 3EC', maker: 'Thermo Fisher', sizes: ['4096x4096'], formats: ['TIFF', 'MRC'] },
  { model: 'Ceta', maker: 'Thermo Fisher', sizes: ['4096x4096'], formats: ['TIFF', 'MRC'] },
  { model: 'K3', maker: 'Gatan', sizes: ['5760x4092', '11520x8184'], formats: ['TIFF', 'MRC'] },
  { model: 'K2', maker: 'Gatan', sizes: ['3838x3710', '7676x7420'], formats: ['TIFF', 'MRC'] }
];

const norm = s => String(s === null || s === undefined ? '' : s).toLowerCase().replace(/[^a-z0-9.]+/g, '');
const tidy = s => String(s === null || s === undefined ? '' : s).trim();
const has = e => e && e.field && e.value !== null && e.value !== undefined && tidy(e.value) !== '';
const where = e => [e.source, e.file && `file ${e.file}`].filter(Boolean).join(', ');
const said = e => `${e.field} = ${e.value}${e.unit ? ` ${e.unit}` : ''} (${where(e)}${e.note ? `; ${e.note}` : ''})`;
const size = (w, h) => { const [a, b] = [Number(w), Number(h)].sort((x, y) => y - x); return a && b ? `${a}x${b}` : null; };
const sizeOf = s => { const m = /(\d+)\s*[x×,]\s*(\d+)/.exec(String(s)); return m ? size(m[1], m[2]) : null; };

// Field kinds.
const F = {
  scopeName: e => e.source !== 'dataset_record' && /instrument|microscope(model|id)?$|scope ?id/i.test(e.field) && !/voltage|camera|detector/i.test(e.field),
  voltage: e => /voltage|accel/i.test(e.field) || /^accel_kv$/i.test(e.field),
  camName: e => /(^|\/)(camera\/name|detector\/cameraname|cameraname)$|binaryresult\.detector$/i.test(e.field),
  camModel: e => /commercialname$/i.test(e.field),
  epu: e => /epuversion|applicationsoftware|software\/version/i.test(e.field),
  pixel: e => /^(pixelsize|psize_a)$/i.test(e.field),
  mag: e => /magnification/i.test(e.field),
  gain: e => e.source === 'gain_file' || /^gain$/i.test(e.field),
  doc: e => e.source === 'document',
  place: e => e.source === 'dataset_record',
  format: e => e.source === 'movie_header' && /^format$/i.test(e.field),
  width: e => e.source === 'movie_header' && /^image_width$/i.test(e.field),
  height: e => e.source === 'movie_header' && /^image_height$/i.test(e.field),
  filter: e => /^filter\//i.test(e.field),
  camSetting: e => /^(camera|detector|custom)\//i.test(e.field)
};

function kv(e) {
  const n = Number(String(e.value).replace(/[^0-9.eE+-]/g, ''));
  if (!Number.isFinite(n) || n <= 0) return null;
  const unit = String(e.unit || '').toLowerCase();
  return Math.round(unit === 'v' || (!unit && n >= 1000) ? n / 1000 : n);
}
const voltsOf = m => (Array.isArray(m.voltagesKv) ? m.voltagesKv : m.voltageKv !== undefined ? [m.voltageKv] : []).map(Number).filter(Number.isFinite);
const idsOf = m => [...new Set([...(m.instrumentIds || []), ...(m.ids || []), m.instrumentId].map(norm).filter(x => x.length >= 3))];
const namesOf = m => [...new Set([m.name, m.model, ...(m.models || []), ...(m.instrumentModels || [])].map(norm).filter(x => x.length >= 3))];
const camsOf = m => (Array.isArray(m.cameras) ? m.cameras : []).filter(c => c && (c.model || c.name));
// A name in free text, as a whole word (so "Falcon 4" is not found inside "Falcon 4i").
const named = (text, name) => { const n = String(name || '').trim(); if (n.length < 2) return false; const esc = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '[\\s_-]*'); return new RegExp(`(^|[^A-Za-z0-9])${esc}(?![A-Za-z0-9])`, 'i').test(String(text)); };
const majorMinor = v => { const m = /(\d+)\.(\d+)/.exec(String(v)); return m ? `${m[1]}.${m[2]}` : null; };

function matchScope(e, list) {
  const v = norm(e.value);
  if (!v) return [];
  if (/id$/i.test(e.field)) return list.filter(m => idsOf(m).includes(v));
  const byId = list.filter(m => idsOf(m).some(x => x.length >= 6 && v.includes(x)));
  if (byId.length) return byId;
  return list.filter(m => namesOf(m).some(x => v === x || v.includes(x) || (v.length >= 4 && x.includes(v))));
}

// A narrowing step: keeps the candidates the clue allows; a clue that allows none of them is a contradiction.
function narrow(state, clue, allowed, grade) {
  const keep = state.cands.filter(c => allowed.includes(c));
  if (!allowed.length) return;
  if (!keep.length) {
    state.contradictions.push(`${clue} points to ${allowed.join(' or ')}, which disagrees with ${state.cands.join(' or ')}`);
    return;
  }
  const effect = keep.length < state.cands.length ? `narrows to ${keep.join(' or ')}` : `fits ${keep.join(' or ')}`;
  state.clues.push({ clue, grade, effect, decisive: keep.length < state.cands.length });
  state.cands = keep;
}

function confidence(state) {
  const strong = state.clues.filter(c => c.grade === 'strong').length;
  const medium = state.clues.filter(c => c.grade === 'medium').length;
  if (state.contradictions.length) return 'low';
  if (strong && strong + medium >= 2) return 'high';
  if (strong || medium >= 2) return 'medium';
  return 'low';
}

// The camera's own clues (no microscope): what the camera candidates are from the files alone.
function cameraOwn(ev, specs) {
  const st = { cands: specs.map(c => c.model), clues: [], contradictions: [] };
  const w = ev.find(F.width);
  const h = ev.find(F.height);
  const dims = w && h ? size(w.value, h.value) : null;
  if (dims) narrow(st, `movie frames ${dims.replace('x', ' x ')} px (${where(w)})`, specs.filter(c => c.sizes.includes(dims)).map(c => c.model), 'strong');
  const fmt = ev.find(F.format);
  if (fmt) {
    const f = tidy(fmt.value).toUpperCase();
    const writers = specs.filter(c => c.formats.includes(f)).map(c => c.model);
    if (writers.length && writers.length < specs.length) narrow(st, `${f} movies (${where(fmt)}): only some cameras write ${f}`, writers, 'medium');
    else st.clues.push({ clue: `${f} movies (${where(fmt)})`, grade: 'none', effect: `says nothing alone: many cameras write ${f}`, decisive: false });
  }
  const gains = ev.filter(F.gain);
  if (gains.some(g => /\.dm4$/i.test(`${g.value} ${g.file}`))) narrow(st, `a .dm4 gain reference (${where(gains[0])}): Gatan's own format`, specs.filter(c => c.maker === 'Gatan').map(c => c.model), 'medium');
  else if (gains.length) st.clues.push({ clue: `gain reference ${gains.map(g => g.file || g.value).join(', ')}`, grade: 'none', effect: 'its type is written by more than one camera: says nothing alone', decisive: false });
  const gw = ev.find(e => /^gain_width$/i.test(e.field));
  const gh = ev.find(e => /^gain_height$/i.test(e.field));
  const gdims = gw && gh ? size(gw.value, gh.value) : null;
  if (gdims) narrow(st, `gain reference ${gdims.replace('x', ' x ')} px (${where(gw)})`, specs.filter(c => c.sizes.includes(gdims)).map(c => c.model), 'medium');
  const docs = ev.filter(F.doc);
  const inDoc = specs.filter(c => docs.some(d => named(d.value, c.model))).map(c => c.model);
  if (inDoc.length) narrow(st, `the collection document names ${inDoc.join(', ')} (${where(docs[0])}; typed by a person)`, inDoc, 'medium');
  return { st, dims };
}

function assess(microscopes, evidence) {
  const list = (Array.isArray(microscopes) ? microscopes : []).filter(m => m && m.name);
  const ev = (Array.isArray(evidence) ? evidence : []).filter(has);
  const xml = ev.filter(e => e.source === 'epu_movie_xml' || e.source === 'epu_session_xml');
  // Camera specs, with the readout sizes seen in the facility's data added.
  const specs = CAMERAS.map(c => ({ ...c, sizes: [...c.sizes] }));
  for (const m of list) {
    for (const c of camsOf(m)) {
      const r = sizeOf(c.readout);
      let s = specs.find(x => norm(x.model) === norm(c.model));
      if (!s && c.model) { s = { model: c.model, maker: '', sizes: [], formats: ['TIFF', 'MRC'] }; specs.push(s); }
      if (s && r && !s.sizes.includes(r)) s.sizes.push(r);
    }
  }
  const camByScope = m => camsOf(m).map(c => c.model).filter(Boolean);
  const facts = [];

  // --- voltages: all records must agree.
  const volts = ev.filter(F.voltage).map(e => ({ e, kv: kv(e) })).filter(x => x.kv);
  const kvs = [...new Set(volts.map(x => x.kv))];
  const voltConflict = kvs.length > 1 ? `the records disagree on the voltage: ${volts.map(x => `${x.kv} kV from ${said(x.e)}`).join('; ')}` : null;

  // --- camera, step 1: named in the XML?
  // The camera used: the movie XML's own fields. Detectors[<name>].CommercialName lists every detector EPU knows, so
  // only the entry of the camera used counts; the session file's camera names (it may list several) are not used.
  const movieXml = ev.filter(e => e.source === 'epu_movie_xml');
  const camNames = movieXml.filter(F.camName);
  const usedName = camNames[0] ? tidy(camNames[0].value).toLowerCase() : null;
  const camModels = movieXml.filter(e => F.camModel(e) && (/^custom\//i.test(e.field) || !e.note || (usedName && String(e.note).toLowerCase().includes(`[${usedName}]`))));
  const camOwn = cameraOwn(ev, specs);
  const cam = { verdict: null, name: camNames[0] ? tidy(camNames[0].value) : null, model: null, used: [], clues: [], contradictions: [], cands: [] };
  const distinct = rows => [...new Set(rows.map(e => tidy(e.value).toLowerCase()))];
  if (distinct(camModels).length > 1 || distinct(camNames).length > 1) {
    cam.verdict = 'cannot_tell';
    cam.contradictions.push(`the records name different cameras: ${[...camModels, ...camNames].map(said).join('; ')}`);
  } else if (camModels.length || camNames.length) {
    cam.verdict = 'confirmed';
    cam.model = camModels[0] ? tidy(camModels[0].value) : null;
    cam.used = [...camModels.slice(0, 1), ...camNames.slice(0, 1)];
    // Cross-check with the files.
    const spec = cam.model && specs.find(s => norm(s.model) === norm(cam.model));
    if (spec && camOwn.dims && !spec.sizes.includes(camOwn.dims)) cam.contradictions.push(`the movie frames are ${camOwn.dims} px, not a ${cam.model} size (${spec.sizes.join(' or ')}): check it`);
    const fmt = ev.find(F.format);
    if (spec && fmt && !spec.formats.includes(tidy(fmt.value).toUpperCase())) cam.contradictions.push(`${cam.model} does not write ${fmt.value} movies: check it`);
  }

  // --- microscope, step 1: named in the XML?
  const scope = { verdict: null, microscope: null, used: [], clues: [], contradictions: [], cands: list.map(m => m.name), notes: [] };
  const naming = xml.filter(F.scopeName);
  if (voltConflict) scope.contradictions.push(voltConflict);
  if (naming.length && !list.length) {
    const models = [...new Set(naming.filter(e => !/id$/i.test(e.field)).map(e => norm(e.value)))];
    scope.verdict = models.length > 1 ? 'cannot_tell' : 'recorded';
    scope.used = naming;
    if (models.length > 1) scope.contradictions.push(`the records name different instruments: ${naming.map(said).join('; ')}`);
  } else if (naming.length) {
    const hits = naming.map(e => ({ e, ms: matchScope(e, list) }));
    const named = [...new Set(hits.flatMap(h => h.ms.map(m => m.name)))];
    const unknown = hits.filter(h => !h.ms.length);
    if (named.length === 1 && !unknown.length) {
      scope.verdict = 'confirmed';
      scope.microscope = list.find(m => m.name === named[0]);
      scope.used = hits.map(h => h.e);
    } else {
      scope.verdict = 'cannot_tell';
      scope.contradictions.push(named.length > 1
        ? `the records point to more than one microscope: ${hits.filter(h => h.ms.length).map(h => `${said(h.e)} -> ${h.ms.map(m => m.name).join(' or ')}`).join('; ')}`
        : `the records name ${unknown.map(h => said(h.e)).join('; ')}, which is not on the facility's list (it may come from another facility)`);
      scope.cands = named;
    }
  }

  // --- microscope, step 2: indirect clues (or cross-checks of a confirmed one).
  const st = { cands: scope.verdict === 'confirmed' ? [scope.microscope.name] : scope.cands, clues: [], contradictions: [] };
  const byName = n => list.find(m => m.name === n);
  if (!voltConflict && kvs.length) narrow(st, `${kvs[0]} kV (${said(volts[0].e)})`, list.filter(m => voltsOf(m).includes(kvs[0])).map(m => m.name), 'strong');
  // The camera: a confirmed one, or the candidates its own clues leave (never the microscope's cameras: no circle).
  const camForScope = cam.verdict === 'confirmed' ? [cam.model || null].filter(Boolean) : camOwn.st.cands.length < specs.length ? camOwn.st.cands : [];
  if (camForScope.length && list.some(m => camByScope(m).length)) {
    const allowed = list.filter(m => camByScope(m).some(c => camForScope.some(x => norm(x) === norm(c)))).map(m => m.name);
    if (allowed.length) narrow(st, `camera ${camForScope.join(' or ')} (${cam.verdict === 'confirmed' ? 'named in the XML' : 'from the movie files'}), seen on ${allowed.join(', ')} in the facility's data`, allowed, 'medium');
    else st.contradictions.push(`camera ${camForScope.join(' or ')} has not been seen on any listed microscope in the facility's data (a microscope not on the list?)`);
  }
  const epu = xml.find(F.epu);
  if (epu && list.some(m => (m.epuVersions || []).length)) {
    const v = majorMinor(epu.value);
    narrow(st, `EPU ${epu.value} (${where(epu)})`, list.filter(m => (m.epuVersions || []).map(majorMinor).includes(v)).map(m => m.name), 'medium');
  }
  const pix = ev.filter(F.pixel).map(e => ({ e, a: Number(e.value) })).find(x => x.a > 0);
  if (pix && list.some(m => (m.pixelSizesA || []).length)) {
    narrow(st, `pixel size ${pix.a} Å (${where(pix.e)})`, list.filter(m => (m.pixelSizesA || []).some(p => Math.abs(Number(p) - pix.a) <= 0.003 * pix.a)).map(m => m.name), 'medium');
  }
  // Magnification: from the XML, or the collection document ("Nominal magnification: 240k").
  const magE = xml.find(F.mag);
  const docMag = ev.filter(F.doc).map(d => /magnification[^0-9]{0,20}(\d+(?:\.\d+)?)\s*(k)?/i.exec(String(d.value))).find(Boolean);
  const mag = magE ? Number(magE.value) : docMag ? Number(docMag[1]) * (docMag[2] ? 1000 : 1) : null;
  if (mag && list.some(m => (m.magnifications || []).length)) {
    narrow(st, `magnification ${mag} (${magE ? where(magE) : 'the collection document, typed by a person'})`, list.filter(m => (m.magnifications || []).map(Number).includes(mag)).map(m => m.name), 'medium');
  }
  const docs = ev.filter(F.doc);
  const docNamed = list.filter(m => docs.some(d => [m.name, m.model, ...(m.instrumentModels || [])].some(x => named(d.value, x)) || idsOf(m).some(x => x.length >= 6 && norm(d.value).includes(x)))).map(m => m.name);
  if (docNamed.length) narrow(st, `the collection document names ${docNamed.join(', ')} (${where(docs[0])}; typed by a person)`, docNamed, 'medium');
  const docKv = docs.map(d => /(?:(\d{2,3})\s*ke?-?v\b|(?:accelerat\w*\s+)?voltage[^0-9]{0,20}(\d{2,3})\b)/i.exec(String(d.value))).filter(Boolean).map(m => ({ 1: m[1] || m[2] })).find(Boolean);
  if (docKv && !kvs.length) narrow(st, `${docKv[1]} kV in the collection document (typed by a person)`, list.filter(m => voltsOf(m).includes(Number(docKv[1]))).map(m => m.name), 'medium');
  const place = ev.find(F.place);
  if (place) {
    const hinted = list.filter(m => namesOf(m).some(x => norm(place.value).includes(x))).map(m => m.name);
    if (hinted.length) narrow(st, `the dataset's place "${place.value}" (${place.note || 'a name'}; weak)`, hinted, 'weak');
  }

  if (scope.verdict === 'confirmed') {
    scope.contradictions.push(...st.contradictions);
    scope.clues = st.clues;
  } else if (scope.verdict !== 'recorded' && !(scope.verdict === 'cannot_tell' && naming.length)) {
    scope.clues = st.clues;
    scope.contradictions.push(...st.contradictions);
    scope.cands = st.cands;
    if (list.length && st.cands.length === 1 && st.clues.some(c => c.decisive)) {
      scope.verdict = 'inferred';
      scope.microscope = byName(st.cands[0]);
      scope.confidence = confidence({ clues: st.clues, contradictions: scope.contradictions });
    } else if (list.length && st.cands.length > 1 && st.clues.some(c => c.decisive)
      && new Set(st.cands.map(n => norm((byName(n) || {}).model || ''))).size === 1 && (byName(st.cands[0]) || {}).model) {
      // All the candidates left are the same model (three Titan Krios): the model is inferred, the serial is not.
      scope.verdict = 'inferred_model';
      scope.model = byName(st.cands[0]).model;
      scope.confidence = confidence({ clues: st.clues, contradictions: scope.contradictions });
    } else {
      scope.verdict = 'cannot_tell';
      if (!list.length) scope.notes.push('MFF has no list of the facility\'s microscopes to narrow the candidates');
    }
  }

  // --- camera, step 2: indirect clues, then the microscope's cameras as the last narrowing clue.
  if (!cam.verdict) {
    const cs = { cands: camOwn.st.cands, clues: [...camOwn.st.clues], contradictions: [...camOwn.st.contradictions] };
    const m = scope.microscope;
    // The microscope's cameras only narrow a camera the files already point to; never the camera from the microscope alone.
    const ownClue = camOwn.st.clues.some(c => c.decisive);
    if (m && camByScope(m).length && ownClue) {
      narrow(cs, `cameras seen on ${m.name} in the facility's data (${camByScope(m).join(', ')}; the microscope is ${scope.verdict})`, camByScope(m), scope.verdict === 'confirmed' ? 'medium' : 'weak');
    } else if (m && camByScope(m).length) {
      cs.cands = camByScope(m);
      cs.clues.push({ clue: `no movie file or camera record was read; cameras seen on ${m.name} in the facility's data: ${camByScope(m).join(', ')}`, grade: 'none', effect: 'candidates only: a camera is never taken from the microscope alone', decisive: false });
    }
    cam.clues = cs.clues;
    cam.contradictions = cs.contradictions;
    cam.cands = cs.cands;
    if (cs.cands.length === 1 && ownClue) {
      cam.verdict = 'inferred';
      cam.model = cs.cands[0];
      cam.confidence = confidence(cs);
    } else {
      cam.verdict = 'cannot_tell';
    }
  } else if (cam.verdict === 'confirmed') {
    const m = scope.microscope;
    if (m && camByScope(m).length && cam.model && !camByScope(m).some(c => norm(c) === norm(cam.model))) {
      cam.contradictions.push(`${cam.model} has not been seen on ${m.name} in the facility's data before: check it`);
    }
  }

  // Facts, whatever the verdicts.
  const w = ev.find(F.width);
  if (camOwn.dims) facts.push(`movie frames ${camOwn.dims.replace('x', ' x ')} px${w && w.file ? ` (${w.file})` : ''}`);
  const fmt = ev.find(F.format);
  if (fmt) facts.push(`format ${fmt.value}`);
  const frames = ev.find(e => e.source === 'movie_header' && /^frames$/i.test(e.field));
  if (frames) facts.push(`${frames.value} frames per movie`);
  if (kvs.length === 1) facts.push(`${kvs[0]} kV`);
  if (pix) facts.push(`pixel size ${pix.a} Å (${where(pix.e)})`);
  return { scope, cam, facts, filter: ev.filter(F.filter), camSettings: xml.filter(e => F.camSetting(e) && !F.camName(e) && !F.camModel(e)), docs };
}

const clueLines = clues => clues.map(c => `- ${c.clue}: ${c.effect}${c.grade !== 'none' ? ` [${c.grade} clue]` : ''}`);

function scopeText(target, microscopes, evidence, problems, a) {
  const s = a.scope;
  const lines = [`Microscope of ${target}:`];
  const volts = m => (voltsOf(m).length ? ` (${voltsOf(m).join(' or ')} kV)` : '');
  if (s.verdict === 'confirmed') lines.push(`VERDICT: confirmed - ${s.microscope.name}${volts(s.microscope)}.`, `Named by: ${s.used.map(said).join('; ')}.`);
  else if (s.verdict === 'recorded') lines.push(`VERDICT: recorded, not matched - the records name the instrument as: ${s.used.map(said).join('; ')}. MFF has no list of the facility's microscopes to match it to.`);
  else if (s.verdict === 'inferred_model') lines.push(`VERDICT: inferred (${s.confidence} confidence) - a ${s.model}, serial unknown (one of ${s.cands.join(', ')}). No record names the microscope; the clues below lead to the model, not to which one. Say "inferred", with the clues.`);
  else if (s.verdict === 'inferred') lines.push(`VERDICT: inferred (${s.confidence} confidence) - ${s.microscope.name}${volts(s.microscope)}. No record names the microscope; the clues below lead to it. Say "inferred", with the clues, and that the data could come from a microscope not on the facility's list.`);
  else lines.push(`VERDICT: cannot tell - ${s.cands.length > 1 ? `the clues leave more than one microscope` : s.contradictions.length ? 'the records disagree' : 'no record or clue narrows it down'}.`, ...(s.cands.length ? [`Candidates left: ${s.cands.join(', ')}.`] : []));
  lines.push(`Camera: ${a.cam.verdict === 'confirmed' ? `${a.cam.model || a.cam.name} (confirmed${a.cam.name && a.cam.model ? `, EPU name ${a.cam.name}` : ''})` : a.cam.verdict === 'inferred' ? `${a.cam.model} (inferred, ${a.cam.confidence} confidence)` : `cannot tell${a.cam.cands.length > 1 && a.cam.cands.length < 5 ? ` (candidates ${a.cam.cands.join(', ')})` : ''}`} - see cryoem_camera for its clues.`);
  if (s.clues.length) lines.push(`Clues${s.verdict === 'confirmed' ? ' (cross-checks)' : ''}:`, ...clueLines(s.clues));
  if (s.contradictions.length) lines.push('Contradictions (tell the person):', ...s.contradictions.map(c => `- ${c}`));
  s.notes.forEach(n => lines.push(`Note: ${n}.`));
  if (a.facts.length) lines.push(`Facts: ${a.facts.join('; ')}.`);
  if ((problems || []).length) lines.push(`Problems reading: ${problems.join('; ')}`);
  lines.push(`Records read: ${evidence.length ? evidence.map(said).join('; ') : 'none'}.`);
  lines.push(`The facility's microscopes: ${microscopes.length ? microscopes.map(m => `${m.name}${voltsOf(m).length ? ` ${voltsOf(m).join('/')} kV` : ''}`).join('; ') : 'none on record'}.`);
  lines.push('Name the microscope only as this VERDICT says (confirmed, or inferred with its clues and confidence, or the candidates left). A title, the person\'s words or what is usual elsewhere is not evidence, and the records never give a site.');
  return lines.join('\n');
}

function cameraText(target, evidence, problems, a) {
  const c = a.cam;
  const lines = [`Camera of ${target}:`];
  if (c.verdict === 'confirmed') {
    lines.push(`VERDICT: confirmed - ${c.model || c.name}${c.model && c.name ? ` (EPU camera name ${c.name})` : ''}.`, `Named by: ${c.used.map(said).join('; ')}.`);
    if (!c.model) lines.push('The camera model or generation is not in the records: give the EPU camera name, and [to check: camera model] where a model is needed.');
  } else if (c.verdict === 'inferred') {
    lines.push(`VERDICT: inferred (${c.confidence} confidence) - ${c.model}. No record names the camera; the clues below lead to it. Say "inferred", with the clues.`);
  } else {
    lines.push(`VERDICT: cannot tell - ${c.cands.length > 1 ? 'the clues leave more than one camera' : c.contradictions.length ? 'the records disagree' : 'no record or clue narrows it down'}.`, ...(c.cands.length ? [`Candidates left: ${c.cands.join(', ')}.`] : []));
  }
  lines.push(`Microscope: ${a.scope.verdict === 'confirmed' ? `${a.scope.microscope.name} (confirmed)` : a.scope.verdict === 'inferred' ? `${a.scope.microscope.name} (inferred, ${a.scope.confidence} confidence)` : a.scope.verdict === 'inferred_model' ? `${a.scope.model}, serial unknown (inferred, ${a.scope.confidence} confidence; one of ${a.scope.cands.join(', ')})` : `not known${a.scope.cands.length > 1 && a.scope.cands.length < 5 ? ` (candidates ${a.scope.cands.join(', ')})` : ''}`} - see cryoem_microscope.`);
  if (c.clues.length) lines.push('Clues:', ...clueLines(c.clues));
  if (c.contradictions.length) lines.push('Contradictions (tell the person):', ...c.contradictions.map(x => `- ${x}`));
  const loc = a.camSettings.find(e => /cameralocation$/i.test(e.field));
  if (loc) lines.push(`Camera location: ${loc.value}.`);
  const counted = a.camSettings.find(e => /electroncount(ed|ingenabled)$/i.test(e.field));
  if (counted) lines.push(`Electron counting: ${counted.value}.`);
  lines.push(a.filter.length
    ? `Energy filter, as written in the file (no unit there): ${a.filter.map(e => `${e.field.replace(/^filter\//, '')} = ${e.value}`).join(', ')}. The file names no filter model.`
    : 'Energy filter: no filter values in the records (none recorded; that does not prove there was none).');
  const rest = a.camSettings.filter(e => !/cameralocation$|electroncount(ed|ingenabled)$/i.test(e.field));
  if (rest.length) lines.push(`Camera settings: ${rest.map(e => `${e.field} = ${e.value}${e.unit ? ` ${e.unit}` : ''}`).join('; ')}.`);
  if (a.facts.length) lines.push(`Facts: ${a.facts.join('; ')}.`);
  if ((problems || []).length) lines.push(`Problems reading: ${problems.join('; ')}`);
  lines.push('Name the camera only as this VERDICT says (confirmed, or inferred with its clues and confidence, or the candidates left). A file format alone, the microscope alone or what is usual is not evidence.');
  return lines.join('\n');
}

module.exports = { assess, scopeText, cameraText, CAMERAS };
