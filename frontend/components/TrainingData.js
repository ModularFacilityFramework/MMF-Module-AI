// Training data (manifest page "training"): the AI module's training-data bank (lib/trainingBank.js:
// examples sent by CrystalEye, Scouteum, TemControl and CryoEM, anonymised, on disc and indexed here)
// and Nucleo's own training records (TrainingTab.js).
// Page state per user: the sub-tab (ai.training.sub), the bank filter (ai.training.bank.filter), the open
// example (ai.training.bank.selected), the dataset form (ai.training.bank.datasetForm). Tables:
// ai.training.bank.tasks, ai.training.bank.examples, ai.training.bank.datasets.
import React, { useCallback, useEffect, useState } from 'react';
import SortedTable from './SortedTable';
import TrainingTab from './TrainingTab';
import { formatDate, formatDateTime, readableDates } from './dates';
import * as S from './styles';
import useHelp from './help';

const SUBS = [
  { key: 'bank', label: 'Overview' },
  { key: 'review', label: 'Review' },
  { key: 'datasets', label: 'Dataset versions' },
  { key: 'nucleo', label: 'Nucleo records' }
];
const FILTER = { area: '', task: '', status: 'unchecked', source: '', labelledBy: '' };
const validFilter = v => Boolean(v) && Object.keys(FILTER).every(k => typeof v[k] === 'string');
const FORM = { pick: '', kind: '', note: '', includeAuto: false };
const validForm = v => Boolean(v) && ['pick', 'kind', 'note'].every(k => typeof v[k] === 'string') && (v.includeAuto === undefined || typeof v.includeAuto === 'boolean');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUS_COLOUR = { unchecked: S.GREY, accepted: S.GREEN, rejected: S.RED };
const LABELLED = { auto: 'automatic', person: 'a person', corrected: 'automatic, corrected by a person' };
const text = err => err.response?.data?.error || 'Something went wrong.';
const dayText = d => (d ? formatDate(`${d}T12:00:00`) : '');
const size = n => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1e3)} kB`);
const labelText = (l) => {
  if (!l) return '-';
  if (l.kind === 'points') return `${l.points.length} point${l.points.length === 1 ? '' : 's'}: ${l.points.slice(0, 4).map(p => `(${p.x}, ${p.y})${p.class ? ` ${p.class}` : ''}`).join(', ')}${l.points.length > 4 ? ' ...' : ''}`;
  if (l.kind === 'boxes') return `${l.boxes.length} box${l.boxes.length === 1 ? '' : 'es'}: ${l.boxes.slice(0, 3).map(b => `${b.w} x ${b.h} at (${b.x}, ${b.y})${b.class ? ` ${b.class}` : ''}`).join(', ')}${l.boxes.length > 3 ? ' ...' : ''}`;
  if (l.kind === 'classes') return l.classes.join(', ');
  return '';
};
const valuesText = v => (v ? Object.entries(v).map(([k, x]) => `${k} ${x}`).join(', ') : '');
const flatText = o => readableDates(Object.entries(o || {}).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v && typeof v === 'object' ? `${v.value}${v.unit ? ` ${v.unit}` : ''}` : String(v)}`).join('; '));

function TrainingData({ coreApi }) {
  const { api, usePageState } = coreApi;
  const { HelpIcon } = useHelp(coreApi);
  const [sub, setSub] = usePageState('ai.training.sub', 'bank', SUBS.map(s => s.key));
  const [filter, setFilter] = usePageState('ai.training.bank.filter', FILTER, validFilter);
  const [summary, setSummary] = useState(null);
  const [error, setError] = useState('');
  const loadSummary = useCallback(() => api.get('/ai/training/bank/summary').then((r) => { setSummary(r.data); setError(''); }).catch(e => setError(text(e))), [api]);
  useEffect(() => { loadSummary(); }, [loadSummary]);
  const openReview = (t, status) => { setFilter({ ...FILTER, area: t.area, task: t.task, status }); setSub('review'); };

  return (
    <div>
      <div className="mff-tabs mff-subtabs" role="tablist" style={{ marginBottom: '12px' }}>
        {SUBS.map(t => <button type="button" role="tab" aria-selected={t.key === sub} key={t.key} className="mff-tab" onClick={() => setSub(t.key)}>{t.label}</button>)}
        <span style={{ marginLeft: 'auto', alignSelf: 'center', padding: '0 8px' }}>
          <HelpIcon page="training" anchor={`bank-${sub}`} label={SUBS.find(t => t.key === sub).label} />
        </span>
      </div>
      {error && sub !== 'nucleo' && <div className="mff-error">{error}</div>}
      {sub === 'bank' && <Overview coreApi={coreApi} summary={summary} onOpen={openReview} />}
      {sub === 'review' && <Review coreApi={coreApi} summary={summary} filter={filter} setFilter={setFilter} onChanged={loadSummary} />}
      {sub === 'datasets' && <Datasets coreApi={coreApi} summary={summary} />}
      {sub === 'nucleo' && <TrainingTab coreApi={coreApi} />}
    </div>
  );
}

function Overview({ coreApi, summary, onOpen }) {
  if (!summary) return <div className="mff-loading">Loading...</div>;
  const n = v => ({ value: r => r[v], type: 'number' });
  return (
    <div>
      <p className="mff-muted">
        Training examples sent by CrystalEye, Scouteum, TemControl and the CryoEM module: an image, the same image marked for people, and its details.
        Nothing in them names a project, a sample or a person. Click a number to review those examples.
      </p>
      <div className="mff-note">
        Folder on disc: <code>{summary.root}</code>{' '}
        {summary.writable ? <span className={S.chipClass(S.GREEN)}>ready</span> : <span className={S.chipClass(S.RED)}>{summary.exists ? 'not writable' : 'not created yet'}</span>}
        {summary.freeBytes !== null && summary.freeBytes !== undefined && <span className="mff-meta"> {size(summary.freeBytes)} free</span>}
        <span className="mff-meta"> (changed on Setup, Training bank)</span>
      </div>
      {summary.tasks.length ? (
        <SortedTable
          coreApi={coreApi}
          rows={summary.tasks}
          rememberAs="ai.training.bank.tasks"
          defaultSort={{ column: 'task', direction: 'asc' }}
          testId="bank-tasks"
          columns={{ task: r => `${r.area}/${r.task}`, total: n('total'), unchecked: n('unchecked'), accepted: n('accepted'), rejected: n('rejected'), sessions: n('sessions') }}
          head={[{ key: 'task', label: 'Area / task' }, { key: 'total', label: 'Examples' }, { key: 'unchecked', label: 'To review' }, { key: 'accepted', label: 'Accepted' },
            { key: 'rejected', label: 'Rejected' }, { key: 'sessions', label: 'Sessions' }]}
          rowKey={r => `${r.area}/${r.task}`}
          renderRow={r => (
            <tr>
              <td>{r.area}/{r.task}</td>
              <td><a href="#review" onClick={(e) => { e.preventDefault(); onOpen(r, ''); }}>{r.total}</a></td>
              {['unchecked', 'accepted', 'rejected'].map(s => <td key={s} ><a href="#review" onClick={(e) => { e.preventDefault(); onOpen(r, s); }}>{r[s]}</a></td>)}
              <td>{r.sessions}</td>
            </tr>
          )}
        />
      ) : <div className="mff-empty">No examples yet: they arrive from CrystalEye, Scouteum, TemControl and the CryoEM module.</div>}
      <div className="mff-box-title">Who may send what</div>
      <div className="mff-meta">
        {Object.entries(summary.sources).map(([app, s]) => <div key={app}>{app}: {s.tasks.join(', ')}</div>)}
      </div>
    </div>
  );
}

function Review({ coreApi, summary, filter, setFilter, onChanged }) {
  const { api, usePageState } = coreApi;
  const [selected, setSelected] = usePageState('ai.training.bank.selected', null, v => v === null || (typeof v === 'string' && UUID_RE.test(v)));
  const [rows, setRows] = useState(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    const params = Object.fromEntries(Object.entries(filter).filter(([, v]) => v));
    return api.get('/ai/training/bank/examples', { params }).then((r) => { setRows(r.data.examples); setMore(r.data.more); setError(''); return r.data.examples; }).catch((e) => { setError(text(e)); return null; });
  }, [api, filter]);
  useEffect(() => { load(); }, [load]);
  const set = (k, v) => setFilter(f => ({ ...f, [k]: v }));
  const tasks = summary ? summary.tasks : [];
  const sources = summary ? Object.keys(summary.sources) : [];
  // After a decision: the next example of the list that is still to review.
  const decided = async (id) => {
    onChanged();
    const before = rows || [];
    const list = await load();
    if (!list) return;
    const i = before.findIndex(r => r.id === id);
    const next = before.slice(i + 1).find(r => r.status === 'unchecked' && list.some(x => x.id === r.id));
    if (next) setSelected(next.id);
  };

  return (
    <div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', marginBottom: '10px' }}>
        <select className="mff-input" aria-label="Task" value={filter.area && filter.task ? `${filter.area}/${filter.task}` : ''}
          onChange={(e) => { const v = e.target.value; const i = v.indexOf('/'); setFilter(f => ({ ...f, area: v ? v.slice(0, i) : '', task: v ? v.slice(i + 1) : '' })); }}>
          <option value="">All tasks</option>
          {tasks.map(t => <option key={`${t.area}/${t.task}`} value={`${t.area}/${t.task}`}>{t.area}/{t.task}</option>)}
        </select>
        <select className="mff-input" aria-label="Status" value={filter.status} onChange={e => set('status', e.target.value)}>
          <option value="">Any status</option><option value="unchecked">To review</option><option value="accepted">Accepted</option><option value="rejected">Rejected</option>
        </select>
        <select className="mff-input" aria-label="Source" value={filter.source} onChange={e => set('source', e.target.value)}>
          <option value="">All sources</option>
          {sources.map(s => <option key={s} value={s}>{s}</option>)}
        </select>
        <select className="mff-input" aria-label="Labelled by" value={filter.labelledBy} onChange={e => set('labelledBy', e.target.value)}>
          <option value="">Labelled by anyone</option>
          {Object.entries(LABELLED).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <span className="mff-meta">{rows ? `${rows.length} example${rows.length === 1 ? '' : 's'} shown${more ? ' (the newest; narrow the filter for older ones)' : ''}` : ''}</span>
      </div>
      {error && <div className="mff-error">{error}</div>}
      {!rows ? <div className="mff-loading">Loading...</div> : rows.length ? (
        <SortedTable
          coreApi={coreApi}
          rows={rows}
          rememberAs="ai.training.bank.examples"
          defaultSort={{ column: 'added', direction: 'desc' }}
          wrapperStyle={{ maxHeight: '320px' }}
          testId="bank-examples"
          columns={{
            added: { value: r => r.created_at, type: 'date' }, day: { value: r => (r.day ? `${r.day}T12:00:00` : null), type: 'date' }, task: r => `${r.area}/${r.task}`,
            source: r => r.source_app, label: r => `${r.label_kind} ${r.label_classes || ''}`, by: r => r.labelled_by,
            image: { value: r => r.width * r.height, type: 'number' }, session: r => r.session_code, status: r => r.status
          }}
          head={[{ key: 'added', label: 'Received' }, { key: 'day', label: 'Taken' }, { key: 'task', label: 'Area / task' }, { key: 'source', label: 'Source' },
            { key: 'label', label: 'Label' }, { key: 'by', label: 'Labelled by' }, { key: 'image', label: 'Image' }, { key: 'session', label: 'Session' }, { key: 'status', label: 'Status' }]}
          rowKey={r => r.id}
          renderRow={r => (
            <tr onClick={() => setSelected(r.id)} style={{ cursor: 'pointer', backgroundColor: r.id === selected ? S.tint(S.C.brand) : undefined }}>
              <td>{formatDateTime(r.created_at)}</td><td>{dayText(r.day)}</td><td>{r.area}/{r.task}</td>
              <td>{r.source_app}{r.via === 'nucleo' ? ' (via Nucleo)' : ''}</td><td>{r.label_kind}{r.label_classes ? `: ${r.label_classes}` : ''}</td>
              <td>{LABELLED[r.labelled_by] || r.labelled_by}</td><td>{r.width} x {r.height}, {r.bit_depth}-bit</td>
              <td><code>{r.session_code}</code></td><td><span className={S.chipClass(STATUS_COLOUR[r.status] || S.GREY)}>{r.status === 'unchecked' ? 'to review' : r.status}</span></td>
            </tr>
          )}
        />
      ) : <div className="mff-empty">No examples match this filter.</div>}
      {selected && <Example key={selected} coreApi={coreApi} id={selected} onClose={() => setSelected(null)} onDecided={decided} onGone={() => setSelected(null)} />}
    </div>
  );
}

function Picture({ coreApi, id, which, label }) {
  const [url, setUrl] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let made = null;
    coreApi.api.get(`/ai/training/bank/examples/${id}/image/${which}`, { responseType: 'blob' })
      .then((r) => { made = URL.createObjectURL(r.data); setUrl(made); })
      .catch(() => setError('The image could not be read.'));
    return () => { if (made) URL.revokeObjectURL(made); };
  }, [coreApi, id, which]);
  return (
    <figure style={{ margin: 0, flex: '1 1 320px', minWidth: 0 }}>
      <figcaption className="mff-meta">{label}</figcaption>
      {error ? <div className="mff-warning">{error}</div> : url ? <img src={url} alt={label} style={{ maxWidth: '100%', maxHeight: '480px', border: `1px solid ${S.C.line}` }} /> : <div className="mff-loading">Loading...</div>}
    </figure>
  );
}

function Example({ coreApi, id, onClose, onDecided, onGone }) {
  const { api, usePageState } = coreApi;
  const [data, setData] = useState(null);
  const [typedNote, setTypedNote] = usePageState('ai.training.bank.note', { id: '', text: '' }, v => Boolean(v) && typeof v.id === 'string' && typeof v.text === 'string');
  const note = typedNote.id === id ? typedNote.text : (data && data.example.review_note) || '';
  const setNote = t => setTypedNote({ id, text: t });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    api.get(`/ai/training/bank/examples/${id}`).then(r => setData(r.data))
      .catch((e) => { if (e.response?.status === 404) onGone(); else setError(text(e)); });
  }, [api, id, onGone]);
  const decide = (status) => {
    setBusy(true);
    api.post(`/ai/training/bank/examples/${id}/review`, { status, note })
      .then(() => { setData(d => ({ ...d, example: { ...d.example, status, review_note: note } })); setTypedNote({ id: '', text: '' }); setError(''); onDecided(id); })
      .catch(e => setError(text(e)))
      .finally(() => setBusy(false));
  };
  if (error && !data) return <div className="mff-error">{error}</div>;
  if (!data) return <div className="mff-loading">Loading...</div>;
  const { example: e, meta } = data;
  return (
    <div className="mff-box" style={{ marginTop: '12px' }} data-testid="bank-example">
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
        <b>{e.area}/{e.task}</b>
        <span className={S.chipClass(STATUS_COLOUR[e.status] || S.GREY)}>{e.status === 'unchecked' ? 'to review' : e.status}</span>
        <span className="mff-meta">example {e.id}</span>
        <button type="button" className={S.btn(S.GREY)} style={{ marginLeft: 'auto' }} onClick={onClose}>Close</button>
      </div>
      {error && <div className="mff-error">{error}</div>}
      {data.missing && <div className="mff-warning">The files of this example are not on disc any more.</div>}
      <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
        <Picture coreApi={coreApi} id={id} which="raw" label="Image (shown with its contrast stretched)" />
        <Picture coreApi={coreApi} id={id} which="marked" label={`Marked (${meta && meta.image.markedBy === 'source' ? 'by the source' : 'drawn from the label'})`} />
      </div>
      {meta && (
        <table className="mff-table" style={{ marginTop: '10px' }}>
          <tbody>
            <tr><td>Label</td><td>{labelText(meta.label)}{meta.label.values ? ` (${valuesText(meta.label.values)})` : ''}{meta.label.confidence !== undefined ? `, confidence ${meta.label.confidence}` : ''}</td></tr>
            <tr><td>Labelled by</td><td>{LABELLED[meta.labelledBy]}{meta.autoLabel ? `; the automatic answer was: ${labelText(meta.autoLabel)}${meta.autoLabel.values ? ` (${valuesText(meta.autoLabel.values)})` : ''}` : ''}</td></tr>
            <tr><td>Source</td><td>{meta.source.app}{meta.source.version ? ` ${meta.source.version}` : ''}{meta.source.via === 'nucleo' ? ', through Nucleo' : ''}</td></tr>
            <tr><td>Instrument</td><td>{flatText(meta.instrument) || '-'}</td></tr>
            <tr><td>Taken</td><td>{dayText(meta.date)}, session <code>{meta.session}</code></td></tr>
            <tr><td>Settings</td><td>{flatText(meta.acquisition) || '-'}</td></tr>
            <tr><td>Image</td><td>{meta.image.raw.file}, {meta.image.raw.width} x {meta.image.raw.height}, {meta.image.raw.channels} channel{meta.image.raw.channels === 1 ? '' : 's'}, {meta.image.raw.dtype}, {size(meta.image.raw.bytes)}{meta.image.blankedAreas ? `; ${meta.image.blankedAreas} area${meta.image.blankedAreas === 1 ? '' : 's'} blanked` : ''}</td></tr>
            {e.stripped.length > 0 && <tr><td>Left out on arrival</td><td>{e.stripped.join('; ')}</td></tr>}
          </tbody>
        </table>
      )}
      <div style={{ display: 'flex', gap: '8px', alignItems: 'center', marginTop: '10px', flexWrap: 'wrap' }}>
        <input className="mff-input" style={{ flex: '1 1 240px' }} aria-label="Review note" placeholder="Note (optional, kept in MFF only)" maxLength={500} value={note} onChange={ev => setNote(ev.target.value)} />
        <button type="button" disabled={busy} className={S.btn(S.GREEN)} onClick={() => decide('accepted')}>Accept</button>
        <button type="button" disabled={busy} className={S.btn(S.RED)} onClick={() => decide('rejected')}>Reject</button>
        {e.status !== 'unchecked' && <button type="button" disabled={busy} className={S.btn(S.GREY)} onClick={() => decide('unchecked')}>Back to review</button>}
      </div>
    </div>
  );
}

function Datasets({ coreApi, summary }) {
  const { api, usePageState } = coreApi;
  const [form, setForm] = usePageState('ai.training.bank.datasetForm', FORM, validForm);
  const [dialog, setDialog] = usePageState('ai.training.bank.datasetOpen', false, v => typeof v === 'boolean');
  const [rows, setRows] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [made, setMade] = useState(null);
  const load = useCallback(() => api.get('/ai/training/bank/datasets').then(r => setRows(r.data.datasets)).catch(e => setError(text(e))), [api]);
  useEffect(() => { load(); }, [load]);
  const includeAuto = form.includeAuto === true;
  const ready = summary ? summary.tasks.filter(t => t.accepted > 0 || (includeAuto && t.uncheckedAuto > 0)) : [];
  const pick = ready.some(t => `${t.area}/${t.task}` === form.pick) ? form.pick : '';
  const make = () => {
    const i = pick.indexOf('/');
    setBusy(true);
    setMade(null);
    api.post('/ai/training/bank/datasets', { area: pick.slice(0, i), task: pick.slice(i + 1), kind: form.kind || undefined, note: form.note, includeUnreviewedAuto: includeAuto })
      .then((r) => { setMade(r.data.dataset); setError(''); setForm(f => ({ ...f, note: '' })); setDialog(false); load(); })
      .catch(e => setError(text(e)))
      .finally(() => setBusy(false));
  };
  const n = v => ({ value: r => r[v], type: 'number' });
  return (
    <div>
      <p className="mff-muted">
        A dataset version is a frozen copy of the accepted examples of one task (and, if you tick the box, the automatic labels nobody has reviewed yet; rejected
        examples never go in), numbered v1, v2, ..., split into training, validation and test sets by session
        (all examples of one session go to the same set). Points and boxes are written in COCO format, classes as one folder per class, values as JSON lines.
        A version never changes: make a new one when more examples are accepted.
      </p>
      <div className="mff-toolbar" style={{ marginBottom: '10px' }}>
        <button type="button" className={S.btn(S.GREEN)} onClick={() => setDialog(true)}>Make a new version</button>
      </div>
      {dialog && (
        <coreApi.ui.Dialog
          title="Make a new dataset version"
          onClose={() => setDialog(false)}
          width={640}
          actions={(
            <>
              <button type="button" className={S.btn(S.GREY)} onClick={() => setDialog(false)}>Cancel</button>
              <button type="button" disabled={!pick || busy} className={S.btn(S.BLUE)} onClick={make}>{busy ? 'Making...' : 'Make a new version'}</button>
            </>
          )}
        >
          {error && <div className="mff-error">{error}</div>}
          <div className="mff-field">
            <label className="mff-label" htmlFor="ai-ds-task">Task</label>
            <select id="ai-ds-task" className="mff-input mff-input-block" value={pick} onChange={e => setForm(f => ({ ...f, pick: e.target.value }))}>
              <option value="">{includeAuto ? 'Choose a task with accepted or unreviewed automatic examples' : 'Choose a task with accepted examples'}</option>
              {ready.map(t => <option key={`${t.area}/${t.task}`} value={`${t.area}/${t.task}`}>{t.area}/{t.task} ({t.accepted} accepted{includeAuto ? `, ${t.uncheckedAuto || 0} unreviewed automatic` : ''})</option>)}
            </select>
          </div>
          <div className="mff-field">
            <label className="mff-label" htmlFor="ai-ds-kind">Label kind</label>
            <select id="ai-ds-kind" className="mff-input mff-input-block" value={form.kind} onChange={e => setForm(f => ({ ...f, kind: e.target.value }))}>
              <option value="">The task's own</option>
              {['points', 'boxes', 'classes', 'values'].map(k => <option key={k} value={k}>{k}</option>)}
            </select>
          </div>
          <div className="mff-field">
            <label className="mff-label" htmlFor="ai-ds-note">Note (optional)</label>
            <input id="ai-ds-note" className="mff-input mff-input-block" maxLength={500} value={form.note} onChange={e => setForm(f => ({ ...f, note: e.target.value }))} />
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <input type="checkbox" checked={includeAuto} onChange={e => setForm(f => ({ ...f, includeAuto: e.target.checked }))} />
            Include unreviewed automatic labels
          </label>
        </coreApi.ui.Dialog>
      )}
      {!dialog && error && <div className="mff-error">{error}</div>}
      {made && <div className="mff-ok">{made.area}/{made.task} v{made.version} made: {made.examples} examples{made.unreviewedAuto ? `, of which ${made.unreviewedAuto} unreviewed automatic` : ''} ({made.train} training, {made.val} validation, {made.test} test), in <code>{made.folder}</code>.</div>}
      {!rows ? <div className="mff-loading">Loading...</div> : rows.length ? (
        <SortedTable
          coreApi={coreApi}
          rows={rows}
          rememberAs="ai.training.bank.datasets"
          defaultSort={{ column: 'made', direction: 'desc' }}
          testId="bank-datasets"
          columns={{ made: { value: r => r.created_at, type: 'date' }, task: r => `${r.area}/${r.task}`, version: n('version'), kind: r => r.kind, format: r => r.format,
            examples: n('examples'), auto: n('unreviewed_auto'), sessions: n('sessions'), train: n('train'), val: n('val'), test: n('test'), note: r => r.note }}
          head={[{ key: 'made', label: 'Made' }, { key: 'task', label: 'Area / task' }, { key: 'version', label: 'Version' }, { key: 'kind', label: 'Label' }, { key: 'format', label: 'Format' },
            { key: 'examples', label: 'Examples' }, { key: 'auto', label: 'Unreviewed automatic' }, { key: 'sessions', label: 'Sessions' }, { key: 'train', label: 'Training' }, { key: 'val', label: 'Validation' }, { key: 'test', label: 'Test' }, { key: 'note', label: 'Note' }]}
          rowKey={r => r.id}
          renderRow={r => (
            <tr>
              <td>{formatDateTime(r.created_at)}</td><td>{r.area}/{r.task}</td><td>v{r.version}</td><td>{r.kind}</td>
              <td>{r.format === 'coco' ? 'COCO' : r.format === 'classes' ? 'folder per class' : 'JSON lines'}</td><td>{r.examples}</td><td>{r.unreviewed_auto || 0}</td><td>{r.sessions}</td>
              <td>{r.train}</td><td>{r.val}</td><td>{r.test}</td><td>{r.note || ''}</td>
            </tr>
          )}
        />
      ) : <div className="mff-empty">No dataset versions yet.</div>}
      {summary && <div className="mff-meta" style={{ marginTop: '8px' }}>Dataset versions are in <code>{summary.root}/_datasets/&lt;area&gt;/&lt;task&gt;/v&lt;N&gt;</code>.</div>}
    </div>
  );
}

export default TrainingData;
