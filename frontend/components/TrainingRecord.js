// One record of Nucleo's AI training-data store (format 1): its images with the
// marks drawn over them, what the image is of (subject), score and class, the
// review (validate, edit, reject), the history with any earlier revision, and,
// for an episode, its steps. Marks are kept in the units they came in
// ("fraction" of the width and height, or "px"); marks added here are fractions.
// Page state kept per user: the unsaved edit (ai.training.draft, while under
// core's size limit), the tool and label (ai.training.tool), the open sections
// (ai.training.recordSections), the image shown (ai.training.image), the review
// note (ai.training.note), the verdicts per view not sent yet (ai.training.verdicts),
// the zoom (ai.training.zoom). A multi-view episode (a rotation) is reviewed view
// by view with keyboard shortcuts (TrainingViews.js). An edit too large for page state holds core's
// automatic reload after an update until it is saved or undone.
// Tables: ai.training.marks, ai.training.history, ai.training.events.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import SortedTable from './SortedTable';
import { formatDateTime, readableDates } from './dates';
import useHold from './holdReload';
import Overlay, { TOOLS, TOOL_LABEL, TOOL_HELP } from './TrainingOverlay';
import { isRotation, contourOf, viewRows, verdictColour, RotationResult, ScoreStrip, ViewTable, SHORTCUTS } from './TrainingViews';
import * as S from './styles';
import useHelp from './help';

// A help icon inside a clickable heading must not fold the section.
const still = e => e.stopPropagation();

export const STATUS_COLOUR = { unchecked: S.GREY, validated: S.GREEN, edited: S.BLUE, rejected: S.RED };
const PAGE_STATE_MAX = 60000; // core keeps at most 64 KB per value
const SECTIONS = { views: true, keys: false, marks: true, subject: true, history: false, events: false, data: false };
const LABEL_RE = /^[a-z0-9_]{1,32}$/;
const MANY_MARKS = 300; // above this the editable table waits for a click
const validDraft = v => v === null || (Boolean(v) && typeof v.id === 'string' && Number.isInteger(v.revision) && Array.isArray(v.marks));
const validTool = v => Boolean(v) && TOOLS.includes(v.tool) && typeof v.label === 'string';
const validSections = v => Boolean(v) && typeof v === 'object' && Object.values(v).every(x => typeof x === 'boolean');
const validVerdicts = v => Boolean(v) && typeof v.id === 'string' && Boolean(v.v) && typeof v.v === 'object'
  && Object.entries(v.v).every(([k, st]) => /^\d{1,4}$/.test(k) && ['validated', 'rejected', 'unchecked'].includes(st));
const validNote = v => Boolean(v) && typeof v.id === 'string' && typeof v.text === 'string' && v.text.length <= 2000;
const validImage = v => Boolean(v) && typeof v.id === 'string' && Number.isInteger(v.index);
const text = err => err.response?.data?.error || 'Something went wrong.';
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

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

function TrainingRecord({ coreApi, id, cases, onClose, onChanged, onGone }) {
  const { api, usePageState } = coreApi;
  const { HelpIcon } = useHelp(coreApi);
  // Read access on the Training data page (core's Access page): the record can be looked at, not reviewed.
  const access = coreApi.useModuleAccess ? coreApi.useModuleAccess('ai') : null;
  const canWrite = !access || typeof access.canWrite !== 'function' || access.canWrite('training');
  const [savedDraft, setSavedDraft, resetSavedDraft] = usePageState('ai.training.draft', null, validDraft);
  const [toolState, setToolState] = usePageState('ai.training.tool', { tool: 'select', label: '' }, validTool);
  const [sectionsSaved, setSections] = usePageState('ai.training.recordSections', SECTIONS, validSections);
  const sections = { ...SECTIONS, ...sectionsSaved };
  const [verdictState, setVerdictState, resetVerdicts] = usePageState('ai.training.verdicts', { id: '', v: {} }, validVerdicts);
  const [zoom, setZoom] = usePageState('ai.training.zoom', 1, [1, 2, 4]);
  const cache = useRef(new Map()); // image sha256 -> Promise of an object URL
  const keys = useRef(null);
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
  const [allFor, setAllFor] = usePageState('ai.training.allMarks', '', v => typeof v === 'string');
  const showAll = allFor === id;
  const [seen, setSeen] = usePageState('ai.training.revision', { id: '', n: 0 }, v => Boolean(v) && typeof v.id === 'string' && Number.isInteger(v.n));
  const wantedRevision = seen.id === id ? seen.n : 0;
  useEffect(() => {
    if (!wantedRevision) { setRevision(null); return; }
    api.get(`/ai/training/records/${id}/revisions/${wantedRevision}`).then((r) => { setRevision(r.data); setSelectedMark(null); })
      .catch((e) => { setError(text(e)); setSeen({ id: '', n: 0 }); });
  }, [api, id, wantedRevision]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = () => api.get(`/ai/training/records/${id}`).then((r) => { setCurrent(r.data.record); setHistory(r.data.history); setError(''); })
    .catch((err) => { if (err.response?.status === 404) onGone(); else setError(text(err)); });
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  const record = revision || current;
  const images = (record && record.images) || [];
  const index = imageState.id === id && imageState.index < images.length ? imageState.index : 0;
  const image = images[index];
  // Images come through a cache, and the next views are fetched ahead, so stepping through a rotation is quick.
  const fetchImage = (sha) => {
    const c = cache.current;
    if (!c.has(sha)) {
      const p = api.get(`/ai/training/images/${sha}`, { params: { max: 1024 }, responseType: 'blob' }).then(r => URL.createObjectURL(r.data));
      c.set(sha, p);
      p.catch(() => c.delete(sha));
    }
    return c.get(sha);
  };
  useEffect(() => () => { for (const p of cache.current.values()) p.then(u => URL.revokeObjectURL(u)).catch(() => {}); cache.current.clear(); }, []);
  useEffect(() => {
    if (!image || !image.sha256) return undefined;
    let alive = true;
    fetchImage(image.sha256).then(url => alive && setImageUrl({ sha: image.sha256, url })).catch(() => alive && setError('The image could not be loaded from Nucleo.'));
    for (const k of [index + 1, index + 2, index - 1]) if (images[k] && images[k].sha256) fetchImage(images[k].sha256).catch(() => {});
    return () => { alive = false; };
  }, [api, image && image.sha256]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const f = e => keys.current && keys.current(e);
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  }, []);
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
  const rotation = isRotation(record);
  const pending = !revision && verdictState.id === id ? verdictState.v : {};
  const rows = rotation ? viewRows(record, draft.marks, pending) : null;
  const row = rows ? rows[index] : null;
  const go = (i) => { if (i >= 0 && i < images.length && i !== index) { setImageState({ id, index: i }); setSelectedMark(null); } };
  const setVerdict = (i, st) => {
    const v = { ...pending };
    const saved = rows[i].saved;
    if (st && st !== saved) v[i] = st; else if (!st && saved) v[i] = 'unchecked'; else delete v[i];
    if (Object.keys(v).length) setVerdictState({ id, v }); else resetVerdicts();
  };
  const judge = (st) => { setVerdict(index, st); if (st) go(index + 1); };
  const nextWhere = (test) => {
    for (let k = 1; k <= rows.length; k++) { const r = rows[(index + k) % rows.length]; if (test(r)) return r.i; }
    return -1;
  };
  const addMark = (m) => {
    const mark = { image: index, ...m, units: 'fraction', ...(newLabel ? { label: newLabel } : {}) };
    if (rotation && m.kind === 'polygon') {
      // On a rotation a drawn outline replaces the view's outline, and the view counts as approved.
      const old = contourOf(draft.marks, index);
      mark.data = { source: 'human' };
      if (old) {
        if (old.m.label) mark.label = old.m.label;
        setDraft(d => ({ ...d, marks: d.marks.map((x, j) => (j === old.k ? mark : x)) }));
        setSelectedMark(old.k);
      } else {
        setDraft(d => ({ ...d, marks: [...d.marks, mark] }));
        setSelectedMark(draft.marks.length);
      }
      setVerdict(index, 'validated');
      setToolState(s => ({ ...s, tool: 'select' }));
      return;
    }
    setDraft(d => ({ ...d, marks: [...d.marks, mark] }));
    setSelectedMark(draft.marks.length);
  };
  const setMark = (i, k, v) => setDraft(d => ({ ...d, marks: d.marks.map((m, j) => (j !== i ? m : v === undefined ? Object.fromEntries(Object.entries(m).filter(([key]) => key !== k)) : { ...m, [k]: v })) }));
  const replaceMark = (i, m) => setDraft(d => ({ ...d, marks: d.marks.map((x, j) => (j === i ? m : x)) }));
  const removeMark = i => { setDraft(d => ({ ...d, marks: d.marks.filter((m, j) => j !== i) })); setSelectedMark(null); };
  const setSubject = (k, v) => setDraft(d => {
    const subject = { ...d.subject };
    if (v === undefined) delete subject[k]; else subject[k] = v;
    return { ...d, subject };
  });
  const toggle = k => setSections(s => ({ ...s, [k]: !s[k] }));
  const num = v => (v === '' ? 0 : Number(v));

  const after = async (fn, done, clearVerdicts) => {
    if (!canWrite) { setError('You can look at this record but not review it: your access to the Training data page is read only.'); return; }
    setBusy(true); setNotice('');
    try {
      await fn(); drop(); setNote(''); setError(''); setNotice(done);
      if (clearVerdicts) resetVerdicts();
      await load(); onChanged();
    } catch (err) { setError(text(err)); } finally { setBusy(false); }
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
  const validate = (st, views) => after(() => api.post(`/ai/training/records/${id}/validation`, { revision: current.revision, ...(st ? { status: st } : {}), note, ...(views ? { images: views } : {}) }),
    { validated: 'Validated.', rejected: 'Rejected.', unchecked: 'Set back to unchecked.' }[st] || 'View verdicts saved.', Boolean(views) || st === 'unchecked');
  // A whole episode: approving it approves every view not rejected; rejecting it keeps the verdicts given.
  const counts = rows ? { ok: rows.filter(r => r.verdict === 'validated').length, bad: rows.filter(r => r.verdict === 'rejected').length } : null;
  const approveEpisode = () => {
    if (dirty) { setError('Save or undo the changed outlines first.'); return; }
    validate('validated', rows.map(r => ({ index: r.i, status: r.verdict === 'rejected' ? 'rejected' : 'validated' })));
  };
  const rejectEpisode = () => {
    if (dirty) { setError('Save or undo the changed outlines first.'); return; }
    validate('rejected', pendingList());
  };
  // The verdicts not sent yet (including "unchecked", which clears a saved one).
  const pendingList = () => (rows || []).filter(r => r.pending).map(r => ({ index: r.i, status: pending[r.i] }));
  const saveVerdicts = () => validate(null, pendingList());
  // Back to unchecked clears the views' verdicts too.
  const uncheck = () => validate('unchecked', rows ? rows.filter(r => r.saved).map(r => ({ index: r.i, status: 'unchecked' })) : undefined);
  // Where to zoom: the middle of the view's outline (on a rotation) or of the selected contour.
  const savedContour = rotation ? contourOf(revision ? revision.marks || [] : current.marks || [], index) : null;
  const focusMark = rotation ? (savedContour || row.contour || {}).m : (selectedMark !== null && draft.marks[selectedMark] && draft.marks[selectedMark].kind === 'polygon' ? draft.marks[selectedMark] : null);
  let focus = { x: 0.5, y: 0.5 };
  if (focusMark && focusMark.points && focusMark.points.length && image) {
    const f = focusMark.units === 'px' ? focusMark.points.map(q => [q[0] / (image.width || 1), q[1] / (image.height || 1)]) : focusMark.points;
    const xs = f.map(q => q[0]); const ys = f.map(q => q[1]);
    focus = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
  }
  const shown = imageUrl && image && imageUrl.sha === image.sha256 ? imageUrl.url : null;

  // Keyboard shortcuts (not while typing in a field).
  keys.current = (e) => {
    const t = e.target;
    if (revision || (t && (['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) || t.isContentEditable))) return;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if ((e.ctrlKey || e.metaKey) && k === 's') { e.preventDefault(); if (dirty && !stale && !busy) saveEdit(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const act = (fn) => { e.preventDefault(); fn(); };
    if (k === 'Escape') act(() => setToolState(s => ({ ...s, tool: 'select' })));
    else if (k === 'z') act(() => setZoom(z => (z === 1 ? 2 : z === 2 ? 4 : 1)));
    else if (k === 'ArrowLeft' && images.length > 1) act(() => go(index - 1));
    else if (k === 'ArrowRight' && images.length > 1) act(() => go(index + 1));
    else if (!rotation) return;
    else if (k === 'a' && e.shiftKey) act(() => !busy && approveEpisode());
    else if (k === 'r' && e.shiftKey) act(() => !busy && rejectEpisode());
    else if (k === 'a') act(() => judge('validated'));
    else if (k === 'r') act(() => judge('rejected'));
    else if (k === 'u') act(() => judge(null));
    else if (k === 'f') act(() => { const i = nextWhere(r => r.flagged); if (i >= 0) go(i); });
    else if (k === 'n') act(() => { const i = nextWhere(r => !r.verdict); if (i >= 0) go(i); });
    else if (k === 'e') act(() => setToolState(s => ({ ...s, tool: 'trace' })));
  };
  const showRevision = n => setSeen(n === current.revision ? { id: '', n: 0 } : { id, n });

  const metaLine = [
    c.label, record.key ? `key ${record.key}` : null,
    record.source ? `from ${record.source.app || record.source.client || '-'}${record.source.instrument ? ` on ${record.source.instrument}` : ''}${record.source.via ? ` (${record.source.via})` : ''}` : null,
    record.marked_by ? `marked by ${record.marked_by}` : null, record.time ? `taken ${formatDateTime(record.time)}` : null,
    `revision ${record.revision}`, record.complete === false ? 'still being uploaded' : null
  ].filter(Boolean).join(' · ');

  return (
    <div style={{ ...S.panel, margin: '15px 0' }} data-testid="training-record">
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
          You are looking at revision {revision.revision}, read-only. <button type="button" style={S.button(S.BLUE)} onClick={() => setSeen({ id: '', n: 0 })}>Back to the current revision ({current.revision})</button>
        </div>
      )}
      {stale && <div style={S.warningBanner}>This record changed after you started your unsaved edit (now revision {current.revision}). Saving will be refused: undo your changes, or note them and start again.</div>}
      {bigDraft && <div style={S.warningBanner}>This unsaved edit is too large to keep if you leave the page: save it before you go.</div>}
      {error && <div style={{ ...S.errorBanner, padding: '8px' }}>{error}</div>}
      {notice && !error && <div style={S.successBanner}>{notice}</div>}

      {rotation && <RotationResult record={record} rows={rows} />}
      {rotation && <ScoreStrip rows={rows} index={index} onGo={go} />}
      {images.length > 1 && (
        <div style={{ display: 'flex', gap: '6px', alignItems: 'center', margin: '8px 0', flexWrap: 'wrap' }}>
          <button type="button" style={S.button(S.GREY, index === 0)} disabled={index === 0} onClick={() => go(index - 1)} title="←">Previous</button>
          {rotation ? (
            <span style={{ fontSize: '13px' }} data-testid="view-line">
              <b>View {index + 1} of {images.length}</b> · {row.angle}° · agreement {row.score === null ? '-' : row.score.toFixed(2)}
              {row.flagged && <span style={{ color: S.C.warn, fontWeight: 600 }}> · flagged</span>}
              {row.verdict && ' '}
              {row.verdict && <span style={S.chip(row.verdict === 'validated' ? S.GREEN : S.RED)}>{row.verdict === 'validated' ? 'approved' : 'rejected'}{row.pending ? ' (not sent yet)' : ''}</span>}
              {!row.contour && <span style={S.small}> · no outline</span>}
            </span>
          ) : <span style={S.small}>Image {index + 1} of {images.length}{image.role ? ` (${image.role})` : ''}{image.name ? `: ${image.name}` : ''}</span>}
          <button type="button" style={S.button(S.GREY, index >= images.length - 1)} disabled={index >= images.length - 1} onClick={() => go(index + 1)} title="→">Next</button>
          {rotation && !revision && (
            <>
              <span style={{ width: '10px' }} />
              <button type="button" style={S.button(S.GREEN)} onClick={() => judge('validated')} title="A">Approve view</button>
              <button type="button" style={S.button(S.RED)} onClick={() => judge('rejected')} title="R">Reject view</button>
              {row.pending && <button type="button" style={S.button(S.GREY)} onClick={() => judge(null)} title="U">Clear</button>}
              <button type="button" style={S.button(S.GREY)} onClick={() => { const i = nextWhere(r => r.flagged); if (i >= 0) go(i); }} title="F">Next flagged</button>
              <button type="button" style={S.button(S.GREY)} onClick={() => { const i = nextWhere(r => !r.verdict); if (i >= 0) go(i); }} title="N">Next without verdict</button>
            </>
          )}
        </div>
      )}
      {!revision && image && (
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', margin: '10px 0' }}>
          <span style={S.small}>Tool:</span>
          {TOOLS.map(t => (
            <button key={t} type="button" aria-pressed={toolState.tool === t} style={S.button(toolState.tool === t ? S.BLUE : S.GREY)}
              onClick={() => setToolState(s => ({ ...s, tool: t }))}>{TOOL_LABEL[t]}</button>
          ))}
          <HelpIcon page="training" anchor="training-correct" label="Correcting a record" />
          <label htmlFor="ai-tr-label" style={S.small}>Label of new marks</label>
          {c.labels
            ? <select id="ai-tr-label" style={S.field} value={newLabel} onChange={e => setToolState(s => ({ ...s, label: e.target.value }))}>{c.labels.map(l => <option key={l} value={l}>{l}</option>)}</select>
            : <input id="ai-tr-label" style={{ ...S.field, width: '140px' }} value={toolState.label} placeholder="none" onChange={e => setToolState(s => ({ ...s, label: e.target.value.toLowerCase() }))} />}
          <button type="button" style={S.button(zoom > 1 ? S.BLUE : S.GREY)} onClick={() => setZoom(z => (z === 1 ? 2 : z === 2 ? 4 : 1))} title="Z">Zoom {zoom}x</button>
        </div>
      )}
      {!revision && image && (
        <div style={{ ...S.small, minHeight: '2.6em', marginTop: '-4px' }}>{TOOL_HELP[toolState.tool]}{rotation && (toolState.tool === 'polygon' || toolState.tool === 'trace') ? ' The new outline replaces this view\'s outline.' : ''}</div>
      )}
      {image ? (
        <div style={{ position: 'relative', display: 'inline-block', maxWidth: '100%', lineHeight: 0, background: S.C.chrome, overflow: 'hidden' }}>
          <div style={{ position: 'relative', transformOrigin: `${focus.x * 100}% ${focus.y * 100}%`,
            transform: zoom > 1 ? `translate(${(0.5 - focus.x) * 100}%, ${(0.5 - focus.y) * 100}%) scale(${zoom})` : undefined }}>
            {shown
              ? <img src={shown} alt={image.name || c.label} draggable={false} style={{ maxWidth: '100%', maxHeight: '70vh', display: 'block', userSelect: 'none' }} />
              : <div style={{ width: '400px', height: '300px' }} />}
            {shown && <Overlay image={image} marks={marksHere} selected={selectedMark} tool={toolState.tool} onAdd={addMark} onSelect={setSelectedMark} onChange={replaceMark} readOnly={Boolean(revision)}
              zoom={zoom} colourOf={rotation ? (m, i) => (row.contour && row.contour.k === i ? verdictColour(row) : null) : undefined} />}
          </div>
        </div>
      ) : <div style={S.empty}>This record has no image{record.complete === false ? ' yet' : ''}.</div>}

      {!revision && (
        <div style={{ margin: '12px 0' }}>
          <input style={{ ...S.field, width: 'min(100%, 460px)', marginBottom: '6px' }} aria-label="Note for the review" placeholder="Note (optional): why it was corrected or rejected" value={note} onChange={e => setNote(e.target.value)} />
          {rotation && (
            <div style={{ ...S.small, marginBottom: '6px' }} data-testid="episode-counts">
              {counts.ok} view{counts.ok === 1 ? '' : 's'} approved, {counts.bad} rejected, {rows.length - counts.ok - counts.bad} without a verdict
              {rows.length - counts.ok - counts.bad > 0 ? ' (approved too when you approve the episode)' : ''}.
              {Object.keys(pending).length > 0 ? ` ${Object.keys(pending).length} verdict${Object.keys(pending).length === 1 ? '' : 's'} not sent yet: they are sent with the episode's approval or rejection, or with Save view verdicts.` : ''}
            </div>
          )}
          {!canWrite && <div style={{ ...S.small, marginBottom: '6px' }}>Read only: your access to the Training data page lets you look at records, not review them.</div>}
          {canWrite && <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
            {rotation ? (
              <>
                <button type="button" style={S.button(S.GREEN, busy || dirty)} disabled={busy || dirty} title={dirty ? 'There are unsaved changes' : 'Shift+A'} onClick={approveEpisode}>Approve episode</button>
                <button type="button" style={S.button(S.RED, busy || dirty)} disabled={busy || dirty} title={dirty ? 'There are unsaved changes' : 'Shift+R'} onClick={rejectEpisode}>Reject episode</button>
                <button type="button" style={S.button(S.BLUE, busy || !Object.keys(pending).length)} disabled={busy || !Object.keys(pending).length}
                  title="Send the view verdicts given so far, without approving or rejecting the episode" onClick={saveVerdicts}>Save view verdicts</button>
              </>
            ) : (
              <button type="button" style={S.button(S.GREEN, busy || dirty)} disabled={busy || dirty} title={dirty ? 'There are unsaved changes' : ''} onClick={() => validate('validated')}>Validate as it is</button>
            )}
            <button type="button" style={S.button(S.BLUE, busy || !dirty || stale)} disabled={busy || !dirty || stale} onClick={saveEdit} title="Ctrl+S">Save as edited</button>
            <button type="button" style={S.button(S.GREY, !dirty)} disabled={!dirty} onClick={drop}>Undo changes</button>
            {!rotation && <button type="button" style={S.button(S.RED, busy || dirty)} disabled={busy || dirty} onClick={() => validate('rejected')}>Reject</button>}
            {status !== 'unchecked' && <button type="button" style={S.button(S.GREY, busy || dirty)} disabled={busy || dirty} onClick={uncheck}>Back to unchecked</button>}
          </div>}
        </div>
      )}

      {rotation && (
        <>
          <div style={{ ...S.heading, cursor: 'pointer' }} onClick={() => toggle('views')}>
            {sections.views ? '▾' : '▸'} Views ({rows.length}) <span onClick={still}><HelpIcon page="training" anchor="training-views" label="Rotations" /></span>
          </div>
          {sections.views && <ViewTable coreApi={coreApi} rows={rows} index={index} onGo={go} />}
          <div style={{ ...S.heading, cursor: 'pointer' }} onClick={() => toggle('keys')}>{sections.keys ? '▾' : '▸'} Keyboard shortcuts</div>
          {sections.keys && (
            <div style={{ display: 'grid', gridTemplateColumns: '90px 1fr', gap: '2px 10px', fontSize: '13px' }} data-testid="shortcuts">
              {SHORTCUTS.map(([k, what]) => <React.Fragment key={k}><kbd style={{ fontFamily: 'monospace' }}>{k}</kbd><span>{what}</span></React.Fragment>)}
            </div>
          )}
        </>
      )}
      <div style={{ ...S.heading, cursor: 'pointer' }} onClick={() => toggle('marks')}>{sections.marks ? '▾' : '▸'} Marks on this image ({marksHere.length}{draft.marks.length !== marksHere.length ? ` of ${draft.marks.length}` : ''})</div>
      {sections.marks && marksHere.length > MANY_MARKS && !showAll && (
        <div style={S.small}>
          {marksHere.length} marks are drawn on the image; click one there to select it.{' '}
          <button type="button" style={S.button(S.GREY)} onClick={() => setAllFor(id)}>Show the table of all {marksHere.length} marks (slow)</button>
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
            <tr style={{ backgroundColor: m.i === selectedMark ? S.tint(S.C.accent, 20) : undefined }} onClick={() => setSelectedMark(m.i)}>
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
          {sections.data && <pre style={{ ...S.pre, maxHeight: '240px' }}>{readableDates(JSON.stringify(record.data, null, 2))}</pre>}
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
              columns={{ index: { value: e => e.index, type: 'number' }, time: { value: e => e.time, type: 'date' }, kind: e => e.kind, data: e => JSON.stringify(e.data || {}) }}
              head={[{ key: 'index', label: 'Step' }, { key: 'time', label: 'When' }, { key: 'kind', label: 'Kind' }, { key: 'data', label: 'Data' }]}
              rowKey={e => e.index}
              renderRow={e => <tr><td style={S.td}>{e.index}</td><td style={S.td}>{formatDateTime(e.time) || '-'}</td><td style={S.td}>{e.kind}</td><td style={{ ...S.td, fontFamily: 'monospace', fontSize: '11px' }}>{readableDates(JSON.stringify(e.data || {})).slice(0, 300)}</td></tr>}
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
