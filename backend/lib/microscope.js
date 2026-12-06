// Which microscope recorded a dataset: decided here, in the backend, from the records the CryoEM
// module reads (EPU session and movie XML, movie headers, the cryoSPARC import settings, the dataset
// record), matched against the facility's microscopes. The model only reports the verdict.
// Only a field that names the instrument (model, serial or ID) can identify it; the voltage, camera
// and pixel size can only confirm or contradict it. With no naming field, or records that disagree,
// the verdict is "cannot tell" with the reason.

const norm = s => String(s === null || s === undefined ? '' : s).toLowerCase().replace(/[^a-z0-9]+/g, '');
const NAMING = /instrument|microscope|scope ?id|scope ?model/i;
const VOLTAGE = /voltage|accel|(^|[^a-z])kv([^a-z]|$)|high ?tension/i;
const CAMERA = /camera|detector/i;

// A voltage value in kV: EPU gives volts (300000), cryoSPARC kV (300).
function kv(e) {
  const n = Number(String(e.value).replace(/[^0-9.eE+-]/g, ''));
  if (!Number.isFinite(n) || n <= 0) return null;
  const unit = String(e.unit || '').toLowerCase();
  if (unit === 'v' || (!unit && n >= 1000)) return Math.round(n / 1000);
  return Math.round(n);
}

const where = e => [e.source, e.file && `file ${e.file}`].filter(Boolean).join(', ');
const said = e => `${e.field} = ${e.value}${e.unit ? ` ${e.unit}` : ''} (${where(e)}${e.note ? `; ${e.note}` : ''})`;

// The words a microscope is known by: its name, model(s) and EPU instrument model(s).
function namesOf(m) {
  const all = [m.name, m.model, ...(m.models || []), ...(m.instrumentModels || [])]; // IDs: idsOf, matched on their own
  return [...new Set(all.map(norm).filter(x => x.length >= 3))];
}
const idsOf = m => [...new Set([...(m.instrumentIds || []), ...(m.ids || []), ...(m.serials || []), m.instrumentId, m.serial].map(norm).filter(x => x.length >= 3))];
const voltsOf = m => (Array.isArray(m.voltagesKv) ? m.voltagesKv : m.voltageKv !== undefined ? [m.voltageKv] : []).map(Number).filter(Number.isFinite);

// Which facility microscopes a naming value points to. An ID field (InstrumentID, MicroscopeID: EPU writes a
// serial, or for some models only its last digits) must equal a listed ID; a model field may contain a listed
// model, name or a long ID (TUNDRA-9963484). A serial/ID match wins over a model-name match.
function matchName(value, microscopes, field = '') {
  const v = norm(value);
  if (!v) return [];
  if (/id$/i.test(field)) return microscopes.filter(m => idsOf(m).includes(v));
  const byId = microscopes.filter(m => idsOf(m).some(x => x.length >= 6 && v.includes(x)));
  if (byId.length) return byId;
  return microscopes.filter(m => namesOf(m).some(x => v === x || v.includes(x) || (v.length >= 4 && x.includes(v))));
}

function decide(microscopes, evidence) {
  const list = Array.isArray(microscopes) ? microscopes.filter(m => m && m.name) : [];
  const ev = (Array.isArray(evidence) ? evidence : []).filter(e => e && e.field && e.value !== null && e.value !== undefined && String(e.value).trim() !== '');
  const naming = ev.filter(e => NAMING.test(e.field) && !VOLTAGE.test(e.field) && !CAMERA.test(e.field));
  const volts = ev.filter(e => VOLTAGE.test(e.field)).map(e => ({ e, kv: kv(e) })).filter(x => x.kv);
  const cameras = ev.filter(e => CAMERA.test(e.field));
  const kvs = [...new Set(volts.map(x => x.kv))];
  const notes = [];
  const fitting = k => list.filter(m => voltsOf(m).includes(k)).map(m => m.name);

  // The voltage records must agree with each other.
  if (kvs.length > 1) {
    return { verdict: 'cannot_tell', reason: `the records disagree on the voltage: ${volts.map(x => `${x.kv} kV from ${said(x.e)}`).join('; ')}`, microscope: null, used: [], notes };
  }
  const k = kvs[0] || null;

  if (!naming.length) {
    const possible = k ? fitting(k) : [];
    return {
      verdict: 'cannot_tell',
      reason: `no record read names the microscope (no instrument model, serial or ID field)${k ? `; the voltage is ${k} kV (${said(volts[0].e)})` : '; the voltage is not recorded either'}`,
      microscope: null, used: [], possible, notes
    };
  }

  // No list of the facility's microscopes: the records' own naming fields are reported, if they agree.
  if (!list.length) {
    const models = [...new Set(naming.filter(e => !/id$/i.test(e.field)).map(e => norm(e.value)))];
    if (models.length > 1) return { verdict: 'cannot_tell', reason: `the records name different instruments: ${naming.map(said).join('; ')}`, microscope: null, used: [], notes };
    return { verdict: 'recorded', reason: 'MFF has no list of the facility\'s microscopes to match it to', microscope: null, used: [...naming, ...(k ? [volts[0].e] : [])], notes };
  }

  // Each naming field points to facility microscopes; they must all point to the same one.
  const hits = naming.map(e => ({ e, ms: matchName(e.value, list, e.field) }));
  const unknown = hits.filter(h => !h.ms.length);
  const named = [...new Set(hits.flatMap(h => h.ms.map(m => m.name)))];
  if (!named.length) {
    return { verdict: 'cannot_tell', reason: `the records name ${unknown.map(h => said(h.e)).join('; ')}, which is not one of the facility's microscopes (it may come from another facility)`, microscope: null, used: [], notes };
  }
  if (named.length > 1) {
    return { verdict: 'cannot_tell', reason: `the records point to more than one microscope: ${hits.filter(h => h.ms.length).map(h => `${said(h.e)} -> ${h.ms.map(m => m.name).join(' or ')}`).join('; ')}`, microscope: null, used: [], notes };
  }
  if (unknown.length) {
    return { verdict: 'cannot_tell', reason: `the records disagree: ${hits.filter(h => h.ms.length).map(h => `${said(h.e)} -> ${h.ms.map(x => x.name).join(' or ')}`).join('; ')}, but ${unknown.map(h => said(h.e)).join('; ')} is not that microscope or any other on the facility's list`, microscope: null, used: [], notes };
  }
  const m = list.find(x => x.name === named[0]);
  const used = hits.filter(h => h.ms.length).map(h => h.e);

  // The voltage must be one the microscope runs at.
  if (k && voltsOf(m).length && !voltsOf(m).includes(k)) {
    return { verdict: 'cannot_tell', reason: `${said(used[0])} names ${m.name}, but the voltage is ${k} kV (${said(volts[0].e)}) and ${m.name} runs at ${voltsOf(m).join(' or ')} kV`, microscope: null, used: [], notes };
  }
  if (k) used.push(volts[0].e);
  const dets = (m.detectors || []).map(norm).filter(Boolean);
  for (const c of cameras) {
    if (dets.length && !dets.some(d => norm(c.value).includes(d) || d.includes(norm(c.value)))) notes.push(`the camera ${said(c)} is not one listed for ${m.name} (${m.detectors.join(', ')}): check it`);
    else used.push(c);
  }
  return { verdict: 'identified', microscope: m, used, reason: null, notes };
}

// The tool's text: the verdict first, then every record read, then the facility's list.
function text(target, microscopes, evidence, problems, d) {
  const lines = [`Microscope of ${target}:`];
  if (d.verdict === 'recorded') {
    lines.push(`VERDICT: recorded, not matched - the data's records name the instrument as: ${d.used.filter(e => NAMING.test(e.field)).map(said).join('; ')}${d.used.some(e => VOLTAGE.test(e.field)) ? `; voltage ${d.used.filter(e => VOLTAGE.test(e.field)).map(said).join('')}` : ''}. ${d.reason}.`);
    lines.push('Say what the records name, exactly as written, with the field and file; do not translate it into another microscope name.');
  } else if (d.verdict === 'identified') {
    const m = d.microscope;
    lines.push(`VERDICT: identified - ${m.name}${voltsOf(m).length ? ` (${voltsOf(m).join(' or ')} kV)` : ''}.`);
    lines.push(`Fields used: ${d.used.map(said).join('; ')}.`);
  } else {
    lines.push(`VERDICT: cannot tell - ${d.reason}.`);
    if ((d.possible || []).length) lines.push(`Facility microscopes that run at that voltage (possible only, NOT the answer): ${d.possible.join(', ')}.`);
    lines.push('Say that you cannot tell which microscope it was, and why. Do not name one as the answer.');
  }
  d.notes.forEach(n => lines.push(`Note: ${n}.`));
  lines.push(`Records read (${evidence.length}):${evidence.length ? '' : ' none'}`);
  evidence.forEach(e => lines.push(`- ${said(e)}`));
  if ((problems || []).length) lines.push(`Problems reading: ${problems.join('; ')}`);
  lines.push(`The facility's microscopes: ${microscopes.length ? microscopes.map(m => `${m.name}${voltsOf(m).length ? ` ${voltsOf(m).join('/')} kV` : ''}${(m.detectors || []).length ? `, ${m.detectors.join('/')}` : ''}`).join('; ') : 'none on record'}.`);
  lines.push('Name the microscope only as this VERDICT says, with the field it came from. Titles, voltage alone, pixel size and what is usual are not evidence.');
  return lines.join('\n');
}

module.exports = { decide, text, kv, matchName };
