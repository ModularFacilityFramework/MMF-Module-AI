// One record of Nucleo's AI training-data store (format 1): its images with the
// marks drawn over them, what the image is of (subject), score and class, the
// review (validate, edit, reject), the history with any earlier revision, and,
// for an episode, its steps. Marks are kept in the units they came in
// ("fraction" of the width and height, or "px"); marks added here are fractions.
// Page state kept per user: the unsaved edit (ai.training.draft, while under
// core's size limit), the tool and label (ai.training.tool), the open sections
// (ai.training.recordSections), the image shown (ai.training.image), the review
// note (ai.training.note). An edit too large for page state holds core's
// automatic reload after an update until it is saved or undone.
// Tables: ai.training.marks, ai.training.history, ai.training.events.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import SortedTable from './SortedTable';
import { formatDateTime } from './dates';
import useHold from './holdReload';
import * as S from './styles';

export const STATUS_COLOUR = { unchecked: S.GREY, validated: S.GREEN, edited: S.BLUE, rejected: S.RED };
const PAGE_STATE_MAX = 60000; // core keeps at most 64 KB per value
const TOOLS = ['select', 'point', 'box'];
const SECTIONS = { marks: true, subject: true, history: false, events: false, data: false };
const LABEL_RE = /^[a-z0-9_]{1,32}$/;
const MANY_MARKS = 300; // above this the editable table waits for a click
const validDraft = v => v === null || (Boolean(v) && typeof v.id === 'string' && Number.isInteger(v.revision) && Array.isArray(v.marks));
const validTool = v => Boolean(v) && TOOLS.includes(v.tool) && typeof v.label === 'string';
const validSections = v => Boolean(v) && Object.keys(SECTIONS).every(k => typeof v[k] === 'boolean');
const validNote = v => Boolean(v) && typeof v.id === 'string' && typeof v.text === 'string' && v.text.length <= 2000;
const validImage = v => Boolean(v) && typeof v.id === 'string' && Number.isInteger(v.index);
const text = err => err.response?.data?.error || 'Something went wrong.';
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const r4 = v => Math.round(v * 10000) / 10000;

// A case from Nucleo's GET /cases (format 1): { name, title, score: [min, max] | null,
// classes: [...], labels: [...] (empty: free labels), subject_required, images_min, links }.
export function caseInfo(cases, c) {
  const raw = typeof c === 'string' ? (cases || []).find(x => x.name === c) || { name: c } : c;
  const s = Array.isArray(raw.score) && raw.score.length === 2 && raw.score.every(Number.isInteger) ? { min: raw.score[0], max: raw.score[1] } : null;
  return {
    key: raw.name, label: raw.title || raw.name, score: s,
    classes: Array.isArray(raw.classes) && raw.classes.length ? raw.classes : null,
    labels: Array.isArray(raw.labels) && raw.labels.length ? raw.labels : null
  };
}
const editable = r => ({ marks: r.marks || [], score: r.score ?? null, class: r.class ?? null, subject: r.subject || {} });

// Marks of one image drawn over it. A mark's units decide how it scales.
function Overlay({ image, marks, selected, tool, onAdd, onSelect, readOnly }) {
  const svg = useRef(null);
  const [drag, setDrag] = useState(null);
  const W = image.width || 1000; const H = image.height || 1000;
  const unit = Math.max(W, H);
  const px = (m, k, v) => (m.units === 'px' ? v : v * (k === 'x' ? W : H));
  const at = (e) => {
    const p = svg.current.createSVGPoint(); p.x = e.clientX; p.y = e.clientY;
    const q = p.matrixTransform(svg.current.getScreenCTM().inverse());
    return { x: Math.min(W, Math.max(0, q.x)), y: Math.min(H, Math.max(0, q.y)) };
  };
  const down = (e) => {
    if (readOnly) return;
    if (tool === 'select') { onSelect(null); return; }
    const p = at(e);
    if (tool === 'point') { onAdd({ kind: 'point', x: r4(p.x / W), y: r4(p.y / H) }); return; }
    try { svg.current.setPointerCapture(e.pointerId); } catch (err) { /* no capture: the drag still works inside the image */ }
    setDrag({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
  };
  const move = (e) => { if (drag) { const p = at(e); setDrag(d => ({ ...d, x1: p.x, y1: p.y })); } };
  const up = () => {
    if (!drag) return;
    const x = Math.min(drag.x0, drag.x1); const y = Math.min(drag.y0, drag.y1);
    const w = Math.abs(drag.x1 - drag.x0); const h = Math.abs(drag.y1 - drag.y0);
    setDrag(null);
    if (w >= 2 && h >= 2) onAdd({ kind: 'box', x: r4(x / W), y: r4(y / H), w: r4(w / W), h: r4(h / H) });
  };
  const colour = i => (i === selected ? '#ff9800' : '#00e5ff');
  const stroke = { fill: 'none', strokeWidth: 2, vectorEffect: 'non-scaling-stroke' };
  return (
    <svg ref={svg} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" data-testid="training-overlay"
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', cursor: readOnly || tool === 'select' ? 'default' : 'crosshair', touchAction: 'none' }}
      onPointerDown={down} onPointerMove={move} onPointerUp={up}>
      {marks.map(({ m, i }) => {
        const x = px(m, 'x', m.x || 0); const y = px(m, 'y', m.y || 0);
        const name = `${i + 1}${m.label ? ` ${m.label}` : ''}${Number.isInteger(m.number) ? ` #${m.number}` : ''}`;
        let shape;
        if (m.kind === 'box') shape = <rect x={x} y={y} width={px(m, 'x', m.w || 0)} height={px(m, 'y', m.h || 0)} stroke={colour(i)} {...stroke} />;
        else if (m.kind === 'polygon') shape = <polygon points={(m.points || []).map(p => `${px(m, 'x', p[0])},${px(m, 'y', p[1])}`).join(' ')} stroke={colour(i)} {...stroke} />;
        else {
          shape = (
            <>
              <circle cx={x} cy={y} r={unit / 120} stroke={colour(i)} {...stroke} />
              <line x1={x - unit / 60} y1={y} x2={x + unit / 60} y2={y} stroke={colour(i)} strokeWidth="1" vectorEffect="non-scaling-stroke" />
              <line x1={x} y1={y - unit / 60} x2={x} y2={y + unit / 60} stroke={colour(i)} strokeWidth="1" vectorEffect="non-scaling-stroke" />
            </>
          );
        }
        const lx = m.kind === 'polygon' && m.points && m.points[0] ? px(m, 'x', m.points[0][0]) : x + (m.kind === 'point' ? unit / 90 : 0);
        const ly = m.kind === 'polygon' && m.points && m.points[0] ? px(m, 'y', m.points[0][1]) : y;
        return (
          <g key={i} onPointerDown={(e) => { if (!readOnly && tool === 'select') { e.stopPropagation(); onSelect(i); } }} style={{ cursor: !readOnly && tool === 'select' ? 'pointer' : undefined }}>
            {shape}
            <text x={lx} y={ly - unit / 150} fontSize={unit / 45} fill={colour(i)} stroke="black" strokeWidth={unit / 900} paintOrder="stroke">{name}</text>
          </g>
        );
      })}
      {drag && <rect x={Math.min(drag.x0, drag.x1)} y={Math.min(drag.y0, drag.y1)} width={Math.abs(drag.x1 - drag.x0)} height={Math.abs(drag.y1 - drag.y0)}
        fill="rgba(255,152,0,0.15)" stroke="#ff9800" strokeDasharray="6 4" strokeWidth="2" vectorEffect="non-scaling-stroke" />}
    </svg>
  );
}

function TrainingRecord({ coreApi, id, cases, onClose, onChanged, onGone }) {
  const { api, usePageState } = coreApi;
  const [savedDraft, setSavedDraft, resetSavedDraft] = usePageState('ai.training.draft', null, validDraft);
  const [toolState, setToolState] = usePageState('ai.training.tool', { tool: 'select', label: '' }, validTool);
  const [sections, setSections] = usePageState('ai.training.recordSections', SECTIONS, validSections);
  const [imageState, setImageState] = usePageState('ai.training.image', { id: '', index: 0 }, validImage);
  const [current, setCurrent] = useState(null);
  const [history, setHistory] = useState([]);
  const [revision, setRevision] = useState(null); // an earlier revision being looked at (read-only)
  const [events, setEvents] = useState(null);
  const [imageUrl, setImageUrl] = useState(null);
  const [bigDraft, setBigDraft] = useState(null);
  const [selectedMark, setSelectedMark] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [noteState, setNoteState, resetNote] = usePageState('ai.training.note', { id: '', text: '' }, validNote);
  const note = noteState.id === id ? noteState.text : '';
  const setNote = t => (t ? setNoteState({ id, text: t.slice(0, 2000) }) : resetNote());
  const [newKey, setNewKey] = useState('');
  const [showAll, setShowAll] = useState(false);

  const load = () => api.get(`/ai/training/records/${id}`).then((r) => { setCurrent(r.data.record); setHistory(r.data.history); setError(''); })
    .catch((err) => { if (err.response?.status === 404) onGone(); else setError(text(err)); });
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  const record = revision || current;
  const images = (record && record.images) || [];
  const index = imageState.id === id && imageState.index < images.length ? imageState.index : 0;
  const image = images[index];
  useEffect(() => {
    if (!image || !image.sha256) { setImageUrl(null); return undefined; }
    let url = null; let alive = true;
    api.get(`/ai/training/images/${image.sha256}`, { params: { max: 1024 }, responseType: 'blob' })
      .then((r) => { if (alive) { url = URL.createObjectURL(r.data); setImageUrl(url); } })
      .catch(() => alive && setError('The image could not be loaded from Nucleo.'));
    return () => { alive = false; if (url) URL.revokeObjectURL(url); };
  }, [api, image && image.sha256]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!sections.events || !current || events) return;
    api.get(`/ai/training/records/${id}/events`).then(r => setEvents(r.data.events || [])).catch(e => setError(text(e)));
  }, [api, id, sections.events, current, events]);

  const c = caseInfo(cases, record ? record.case : '');
  const base = useMemo(() => (current ? editable(current) : null), [current]);
  const stored = bigDraft && bigDraft.id === id ? bigDraft : (savedDraft && savedDraft.id === id ? savedDraft : null);
  const draft = revision ? editable(revision) : (stored ? { marks: stored.marks, score: stored.score, class: stored.class, subject: stored.subject } : base);
  const dirty = Boolean(!revision && current && draft && !same(draft, base));
  const stale = Boolean(stored && current && stored.revision !== current.revision && dirty);

  const setDraft = (fn) => {
    const fields = fn(draft);
    if (same(fields, base)) { setBigDraft(null); resetSavedDraft(); return; }
    const next = { ...fields, id, revision: stored ? stored.revision : current.revision };
    if (JSON.stringify(next).length > PAGE_STATE_MAX) { setBigDraft(next); resetSavedDraft(); } else { setBigDraft(null); setSavedDraft(next); }
  };
  useHold(coreApi, Boolean(bigDraft), 'An unsaved edit of a training record is too large to keep over a reload: save it first.');
  const drop = () => { setBigDraft(null); resetSavedDraft(); setSelectedMark(null); };

  if (error && !current) return <div style={S.errorBanner}>{error}</div>;
  if (!current) return <div style={S.loading}>Loading...</div>;

  const status = (record.validation && record.validation.status) || 'unchecked';
  const marksHere = draft.marks.map((m, i) => ({ m, i })).filter(({ m }) => (m.image || 0) === index);
  const labelOk = l => (c.labels ? c.labels.includes(l) : l === '' || LABEL_RE.test(l));
  const newLabel = toolState.label && labelOk(toolState.label) ? toolState.label : (c.labels ? c.labels[0] : '');
  const addMark = (m) => {
    setDraft(d => ({ ...d, marks: [...d.marks, { image: index, ...m, units: 'fraction', ...(newLabel ? { label: newLabel } : {}) }] }));
    setSelectedMark(draft.marks.length);
  };
  const setMark = (i, k, v) => setDraft(d => ({ ...d, marks: d.marks.map((m, j) => (j !== i ? m : v === undefined ? Object.fromEntries(Object.entries(m).filter(([key]) => key !== k)) : { ...m, [k]: v })) }));
  const removeMark = i => { setDraft(d => ({ ...d, marks: d.marks.filter((m, j) => j !== i) })); setSelectedMark(null); };
  const setSubject = (k, v) => setDraft(d => {
    const subject = { ...d.subject };
    if (v === undefined) delete subject[k]; else subject[k] = v;
    return { ...d, subject };
  });
  const toggle = k => setSections(s => ({ ...s, [k]: !s[k] }));
  const num = v => (v === '' ? 0 : Number(v));

  const after = async (fn, done) => {
    setBusy(true); setNotice('');
    try { await fn(); drop(); setNote(''); setError(''); setNotice(done); await load(); onChanged(); } catch (err) { setError(text(err)); } finally { setBusy(false); }
  };
  // Only what changed is sent. A mark kept as it was goes as its index in the
  // record, so even a record of megabytes is saved with a small request.
  const saveEdit = () => {
    const body = { revision: stored ? stored.revision : current.revision, note };
    if (!same(draft.marks, base.marks)) {
      const at = new Map();
      base.marks.forEach((m, i) => { const k = JSON.stringify(m); if (!at.has(k)) at.set(k, []); at.get(k).push(i); });
      body.marks = draft.marks.map((m) => { const free = at.get(JSON.stringify(m)); return free && free.length ? free.shift() : m; });
    }
    for (const k of ['score', 'class', 'subject']) if (!same(draft[k], base[k])) body[k] = draft[k];
    // the score's text (e.g. CrystalEye's "Needles") belonged to the old score; MFF does not know the new one's
    if ('score' in body) body.score_label = null;
    return after(() => api.patch(`/ai/training/records/${id}`, body), 'Saved as edited.');
  };
  const validate = st => after(() => api.post(`/ai/training/records/${id}/validation`, { revision: current.revision, status: st, note }),
    { validated: 'Validated.', rejected: 'Rejected.', unchecked: 'Set back to unchecked.' }[st]);
  const showRevision = n => (n === current.revision ? setRevision(null)
    : api.get(`/ai/training/records/${id}/revisions/${n}`).then(r => { setRevision(r.data); setSelectedMark(null); }).catch(e => setError(text(e))));

  const metaLine = [
    c.label, record.key ? `key ${record.key}` : null,
    record.source ? `from ${record.source.app || record.source.client || '-'}${record.source.instrument ? ` on ${record.source.instrument}` : ''}${record.source.via ? ` (${record.source.via})` : ''}` : null,
    record.marked_by ? `marked by ${record.marked_by}` : null, record.time ? `taken ${formatDateTime(record.time)}` : null,
    `revision ${record.revision}`, record.complete === false ? 'still being uploaded' : null
  ].filter(Boolean).join(' · ');

  return (
    <div style={{ border: '1px solid #dee2e6', borderRadius: '4px', padding: '12px', margin: '15px 0' }} data-testid="training-record">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
        <div>
          <span style={{ fontWeight: 600 }}>{c.label}</span> <span style={S.chip(STATUS_COLOUR[status] || S.GREY)}>{status}</span>
          {record.validation && record.validation.by && <span style={S.small}> by {record.validation.by} on {formatDateTime(record.validation.at)}{record.validation.note ? `: ${record.validation.note}` : ''}</span>}
          <div style={S.small}>{metaLine}</div>
        </div>
        <button type="button" style={S.button(S.GREY)} onClick={onClose}>Close</button>
      </div>
      {revision && (
        <div style={S.warningBanner}>
          You are looking at revision {revision.revision}, read-only. <button type="button" style={S.button(S.BLUE)} onClick={() => setRevision(null)}>Back to the current revision ({current.revision})</button>
        </div>
      )}
      {stale && <div style={S.warningBanner}>This record changed after you started your unsaved edit (now revision {current.revision}). Saving will be refused: undo your changes, or note them and start again.</div>}
      {bigDraft && <div style={S.warningBanner}>This unsaved edit is too large to keep if you leave the page: save it before you go.</div>}
      {error && <div style={{ ...S.errorBanner, padding: '8px' }}>{error}</div>}
      {notice && !error && <div style={S.successBanner}>{notice}</div>}

      {images.length > 1 && (
        <div style={{ display: 'flex', gap: '6px', alignItems: 'center', margin: '8px 0' }}>
          <button type="button" style={S.button(S.GREY, index === 0)} disabled={index === 0} onClick={() => setImageState({ id, index: index - 1 })}>Previous</button>
          <span style={S.small}>Image {index + 1} of {images.length}{image.role ? ` (${image.role})` : ''}{image.name ? `: ${image.name}` : ''}</span>
          <button type="button" style={S.button(S.GREY, index >= images.length - 1)} disabled={index >= images.length - 1} onClick={() => setImageState({ id, index: index + 1 })}>Next</button>
        </div>
      )}
      {!revision && image && (
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', margin: '10px 0' }}>
          <span style={S.small}>Tool:</span>
          {TOOLS.map(t => (
            <button key={t} type="button" aria-pressed={toolState.tool === t} style={S.button(toolState.tool === t ? S.BLUE : S.GREY)}
              onClick={() => setToolState(s => ({ ...s, tool: t }))}>{{ select: 'Select', point: 'Add point', box: 'Add box' }[t]}</button>
          ))}
          <label htmlFor="ai-tr-label" style={S.small}>Label of new marks</label>
          {c.labels
            ? <select id="ai-tr-label" style={S.field} value={newLabel} onChange={e => setToolState(s => ({ ...s, label: e.target.value }))}>{c.labels.map(l => <option key={l} value={l}>{l}</option>)}</select>
            : <input id="ai-tr-label" style={{ ...S.field, width: '140px' }} value={toolState.label} placeholder="none" onChange={e => setToolState(s => ({ ...s, label: e.target.value.toLowerCase() }))} />}
          <span style={S.small}>{toolState.tool === 'point' ? 'Click on the image.' : toolState.tool === 'box' ? 'Drag on the image.' : 'Click a mark to select it.'}</span>
        </div>
      )}
      {image ? (
        <div style={{ position: 'relative', display: 'inline-block', maxWidth: '100%', lineHeight: 0, background: '#222' }}>
          {imageUrl
            ? <img src={imageUrl} alt={image.name || c.label} draggable={false} style={{ maxWidth: '100%', maxHeight: '70vh', display: 'block', userSelect: 'none' }} />
            : <div style={{ width: '400px', height: '300px' }} />}
          {imageUrl && <Overlay image={image} marks={marksHere} selected={selectedMark} tool={toolState.tool} onAdd={addMark} onSelect={setSelectedMark} readOnly={Boolean(revision)} />}
        </div>
      ) : <div style={S.empty}>This record has no image{record.complete === false ? ' yet' : ''}.</div>}

      {!revision && (
        <div style={{ margin: '12px 0' }}>
          <input style={{ ...S.field, width: 'min(100%, 460px)', marginBottom: '6px' }} aria-label="Note for the review" placeholder="Note (optional): why it was corrected or rejected" value={note} onChange={e => setNote(e.target.value)} />
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
            <button type="button" style={S.button(S.GREEN, busy || dirty)} disabled={busy || dirty} title={dirty ? 'There are unsaved changes' : ''} onClick={() => validate('validated')}>Validate as it is</button>
            <button type="button" style={S.button(S.BLUE, busy || !dirty || stale)} disabled={busy || !dirty || stale} onClick={saveEdit}>Save as edited</button>
            <button type="button" style={S.button(S.GREY, !dirty)} disabled={!dirty} onClick={drop}>Undo changes</button>
            <button type="button" style={S.button(S.RED, busy || dirty)} disabled={busy || dirty} onClick={() => validate('rejected')}>Reject</button>
            {status !== 'unchecked' && <button type="button" style={S.button(S.GREY, busy || dirty)} disabled={busy || dirty} onClick={() => validate('unchecked')}>Back to unchecked</button>}
          </div>
        </div>
      )}

      <div style={{ ...S.heading, cursor: 'pointer' }} onClick={() => toggle('marks')}>{sections.marks ? '▾' : '▸'} Marks on this image ({marksHere.length}{draft.marks.length !== marksHere.length ? ` of ${draft.marks.length}` : ''})</div>
      {sections.marks && marksHere.length > MANY_MARKS && !showAll && (
        <div style={S.small}>
          {marksHere.length} marks are drawn on the image; click one there to select it.{' '}
          <button type="button" style={S.button(S.GREY)} onClick={() => setShowAll(true)}>Show the table of all {marksHere.length} marks (slow)</button>
        </div>
      )}
      {sections.marks && (marksHere.length <= MANY_MARKS || showAll) && (marksHere.length ? (
        <SortedTable
          coreApi={coreApi}
          rows={marksHere.map(({ m, i }) => ({ ...m, n: i + 1, i }))}
          rememberAs="ai.training.marks"
          columns={{ n: { value: m => m.n, type: 'number' }, kind: m => m.kind, label: m => m.label, number: { value: m => m.number, type: 'number' }, x: { value: m => m.x, type: 'number' }, y: { value: m => m.y, type: 'number' }, w: { value: m => m.w, type: 'number' }, h: { value: m => m.h, type: 'number' }, units: m => m.units }}
          head={[{ key: 'n', label: '#' }, { key: 'kind', label: 'Kind' }, { key: 'label', label: 'Label' }, { key: 'number', label: 'Number' }, { key: 'x', label: 'x' }, { key: 'y', label: 'y' }, { key: 'w', label: 'Width' }, { key: 'h', label: 'Height' }, { key: 'units', label: 'Units' }, { key: 'actions', label: '' }]}
          rowKey={m => m.i}
          renderRow={m => (
            <tr style={{ backgroundColor: m.i === selectedMark ? '#fff3e0' : undefined }} onClick={() => setSelectedMark(m.i)}>
              <td style={S.td}>{m.n}</td><td style={S.td}>{m.kind}{m.kind === 'polygon' ? ` (${(m.points || []).length} points)` : ''}</td>
              <td style={S.td}>{revision ? (m.label || '-') : c.labels
                ? <select style={S.field} aria-label={`Label of mark ${m.n}`} value={m.label || ''} onChange={e => setMark(m.i, 'label', e.target.value || undefined)}><option value="">none</option>{c.labels.map(l => <option key={l} value={l}>{l}</option>)}</select>
                : <input style={{ ...S.field, width: '110px' }} aria-label={`Label of mark ${m.n}`} value={m.label || ''} onChange={e => setMark(m.i, 'label', e.target.value.toLowerCase() || undefined)} />}</td>
              <td style={S.td}>{revision ? (m.number ?? '-') : <input type="number" min="0" step="1" style={{ ...S.field, width: '70px' }} aria-label={`Number of mark ${m.n}`} value={m.number ?? ''} onChange={e => setMark(m.i, 'number', e.target.value === '' ? undefined : Math.round(Number(e.target.value)))} />}</td>
              {['x', 'y', 'w', 'h'].map(k => (
                <td key={k} style={S.td}>
                  {m[k] === undefined ? '-' : revision ? m[k] : <input type="number" step={m.units === 'px' ? '0.1' : '0.001'} style={{ ...S.field, width: '80px' }} aria-label={`${k} of mark ${m.n}`} value={m[k]} onChange={e => setMark(m.i, k, num(e.target.value))} />}
                </td>
              ))}
              <td style={S.td}>{m.units}</td>
              <td style={S.td}>{!revision && <button type="button" style={S.button(S.RED)} onClick={(e) => { e.stopPropagation(); removeMark(m.i); }}>Remove</button>}</td>
            </tr>
          )}
        />
      ) : <div style={S.empty}>No marks on this image{revision ? '' : ': choose "Add point" or "Add box" and mark it'}.</div>)}

      <div style={{ ...S.heading, cursor: 'pointer' }} onClick={() => toggle('subject')}>{sections.subject ? '▾' : '▸'} What the image is</div>
      {sections.subject && (
        <div style={{ display: 'grid', gridTemplateColumns: '160px minmax(200px, 460px)', gap: '6px', alignItems: 'center', fontSize: '13px' }}>
          {c.score && (
            <>
              <label htmlFor="ai-tr-score">Score ({c.score.min} to {c.score.max})</label>
              <select id="ai-tr-score" style={S.field} disabled={Boolean(revision)} value={draft.score ?? ''} onChange={e => setDraft(d => ({ ...d, score: e.target.value === '' ? null : Number(e.target.value) }))}>
                <option value="">not scored</option>
                {Array.from({ length: c.score.max - c.score.min + 1 }, (_, k) => c.score.min + k).map(v => <option key={v} value={v}>{v}{v === record.score && record.score_label ? ` (${record.score_label})` : ''}</option>)}
              </select>
            </>
          )}
          {c.classes && (
            <>
              <label htmlFor="ai-tr-class">Class</label>
              <select id="ai-tr-class" style={S.field} disabled={Boolean(revision)} value={draft.class || ''} onChange={e => setDraft(d => ({ ...d, class: e.target.value || null }))}>
                <option value="">not classed</option>
                {c.classes.map(v => <option key={v} value={v}>{v}</option>)}
              </select>
            </>
          )}
          {Object.keys(draft.subject).map(k => (
            <React.Fragment key={k}>
              <label htmlFor={`ai-tr-subject-${k}`}>{k}</label>
              <span style={{ display: 'flex', gap: '4px' }}>
                <input id={`ai-tr-subject-${k}`} style={{ ...S.field, flex: 1 }} disabled={Boolean(revision)} value={draft.subject[k] === null ? '' : String(draft.subject[k])}
                  onChange={e => setSubject(k, typeof draft.subject[k] === 'number' && e.target.value !== '' && !Number.isNaN(Number(e.target.value)) ? Number(e.target.value) : e.target.value)} />
                {!revision && <button type="button" style={S.button(S.GREY)} onClick={() => setSubject(k, undefined)}>Remove</button>}
              </span>
            </React.Fragment>
          ))}
          {!revision && Object.keys(draft.subject).length < 32 && (
            <>
              <label htmlFor="ai-tr-newkey">Add a field</label>
              <span style={{ display: 'flex', gap: '4px' }}>
                <input id="ai-tr-newkey" style={{ ...S.field, flex: 1 }} placeholder="name, e.g. sample, session, barcode" value={newKey} onChange={e => setNewKey(e.target.value)} />
                <button type="button" style={S.button(S.BLUE, !/^[A-Za-z0-9_]{1,40}$/.test(newKey) || newKey in draft.subject)}
                  disabled={!/^[A-Za-z0-9_]{1,40}$/.test(newKey) || newKey in draft.subject} onClick={() => { setSubject(newKey, ''); setNewKey(''); }}>Add</button>
              </span>
            </>
          )}
          {image && <><span>Image</span><span style={S.small}>{image.name || image.sha256.slice(0, 12)} · {image.width}x{image.height} px · {image.type}{image.time ? ` · ${formatDateTime(image.time)}` : ''}</span></>}
          {Array.isArray(record.links) && record.links.length > 0 && (
            <><span>Links</span><span style={S.small}>{record.links.map(l => `${l.rel}: ${l.to || (l.key ? `${l.case} ${l.key}` : JSON.stringify(l.ref))}`).join('; ')}</span></>
          )}
          <span>Created</span><span style={S.small}>{formatDateTime(record.created)}{record.updated_by ? ` · last change by ${record.updated_by}, ${formatDateTime(record.updated)}` : ''}</span>
        </div>
      )}

      {record.data && Object.keys(record.data).length > 0 && (
        <>
          <div style={{ ...S.heading, cursor: 'pointer' }} onClick={() => toggle('data')}>{sections.data ? '▾' : '▸'} Other data</div>
          {sections.data && <pre style={{ fontSize: '12px', background: '#f8f9fa', padding: '8px', maxHeight: '240px', overflow: 'auto' }}>{JSON.stringify(record.data, null, 2)}</pre>}
        </>
      )}

      {(record.event_count > 0 || record.complete === false) && (
        <>
          <div style={{ ...S.heading, cursor: 'pointer' }} onClick={() => toggle('events')}>{sections.events ? '▾' : '▸'} Steps of this episode ({record.event_count || 0})</div>
          {sections.events && (events ? (
            <SortedTable
              coreApi={coreApi}
              rows={events}
              rememberAs="ai.training.events"
              defaultSort={{ column: 'index', direction: 'asc' }}
              wrapperStyle={{ maxHeight: '300px' }}
              columns={{ index: { value: e => e.index, type: 'number' }, time: { value: e => e.time, type: 'date' }, kind: e => e.kind }}
              head={[{ key: 'index', label: 'Step' }, { key: 'time', label: 'When' }, { key: 'kind', label: 'Kind' }, { key: 'data', label: 'Data' }]}
              rowKey={e => e.index}
              renderRow={e => <tr><td style={S.td}>{e.index}</td><td style={S.td}>{formatDateTime(e.time) || '-'}</td><td style={S.td}>{e.kind}</td><td style={{ ...S.td, fontFamily: 'monospace', fontSize: '11px' }}>{JSON.stringify(e.data || {}).slice(0, 300)}</td></tr>}
            />
          ) : <div style={S.loading}>Loading...</div>)}
        </>
      )}

      <div style={{ ...S.heading, cursor: 'pointer' }} onClick={() => toggle('history')}>{sections.history ? '▾' : '▸'} History ({history.length})</div>
      {sections.history && (
        <SortedTable
          coreApi={coreApi}
          rows={history.map((h, k) => ({ ...h, k }))}
          rememberAs="ai.training.history"
          defaultSort={{ column: 'when', direction: 'desc' }}
          columns={{ revision: { value: h => h.revision, type: 'number' }, when: { value: h => h.at, type: 'date' }, by: h => h.by, op: h => h.op, fields: h => (h.fields || []).join(', '), note: h => h.note }}
          head={[{ key: 'revision', label: 'Revision' }, { key: 'when', label: 'When' }, { key: 'by', label: 'Who' }, { key: 'op', label: 'What' }, { key: 'fields', label: 'Changed' }, { key: 'note', label: 'Note' }, { key: 'actions', label: '' }]}
          rowKey={h => h.k}
          renderRow={h => (
            <tr>
              <td style={S.td}>{h.revision}</td><td style={S.td}>{formatDateTime(h.at)}</td><td style={S.td}>{h.by || '-'}{h.via ? ` (${h.via})` : ''}</td>
              <td style={S.td}>{h.op}</td><td style={S.td}>{(h.fields || []).join(', ') || '-'}</td><td style={S.td}>{h.note || '-'}</td>
              <td style={S.td}>{Number.isInteger(h.revision) && h.op !== 'append' && (
                <button type="button" style={S.button((revision ? revision.revision : current.revision) === h.revision ? S.BLUE : S.GREY)} onClick={() => showRevision(h.revision)}>
                  {h.revision === current.revision ? 'Current' : 'Show'}
                </button>
              )}</td>
            </tr>
          )}
        />
      )}
    </div>
  );
}

export default TrainingRecord;
