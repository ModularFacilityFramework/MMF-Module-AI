// Training data (manifest page "training"): browse Nucleo's AI training-data
// store (format 1), see each image with its marks, edit and validate. Nucleo
// keeps every record; this page only reads and reviews through the backend.
// Page state kept per user: the filter (ai.training.filter), the open record
// (ai.training.selected) and the open sections (ai.training.sections); the
// record view keeps its own (TrainingRecord.js). Table: ai.training.records.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import SortedTable from './SortedTable';
import TrainingRecord, { STATUS_COLOUR, caseInfo } from './TrainingRecord';
import { formatDateTime, readableDates } from './dates';
import * as S from './styles';
import useHelp from './help';

const HEAD = [['updated', 'Updated'], ['case', 'Case'], ['subject', 'Subject'], ['app', 'App'], ['by', 'Marked by'], ['images', 'Images'],
  ['marks', 'Marks'], ['score', 'Score'], ['class', 'Class'], ['status', 'Status']];

const STATUSES = ['unchecked', 'validated', 'edited', 'rejected'];
const FILTER = { case: '', status: '', app: '', marked_by: '', subjectKey: '', subjectValue: '' };
const validFilter = v => Boolean(v) && Object.keys(FILTER).every(k => typeof v[k] === 'string');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = err => err.response?.data?.error || 'Something went wrong.';
const statusOf = r => (r.validation && r.validation.status) || r.status || 'unchecked';
const countOf = (r, list, count) => (Number.isInteger(r[count]) ? r[count] : Array.isArray(r[list]) ? r[list].length : null);
const appOf = r => (r.source && (r.source.app || r.source.client)) || r.app;
const subjectText = r => readableDates(r.subject && typeof r.subject === 'object' ? Object.entries(r.subject).slice(0, 4).map(([k, v]) => `${k}: ${v}`).join(', ') : '');

function TrainingTab({ coreApi }) {
  const { api, usePageState } = coreApi;
  const { HelpIcon, HelpTip } = useHelp(coreApi);
  const [filter, setFilter] = usePageState('ai.training.filter', FILTER, validFilter);
  const [selected, setSelected] = usePageState('ai.training.selected', null, v => v === null || (typeof v === 'string' && UUID_RE.test(v)));
  const [status, setStatus] = useState(null);
  const [rows, setRows] = useState(null);
  const [next, setNext] = useState(null);
  const [error, setError] = useState('');
  const [typed, setTyped] = useState({ marked_by: filter.marked_by, subjectValue: filter.subjectValue });

  useEffect(() => { api.get('/ai/training/status').then(r => setStatus(r.data)).catch(e => setError(text(e))); }, [api]);
  const params = useCallback((after) => {
    const p = {};
    for (const k of ['case', 'status', 'app', 'marked_by']) if (filter[k]) p[k] = filter[k];
    if (/^[A-Za-z0-9_]{1,40}$/.test(filter.subjectKey) && filter.subjectValue) p[`subject.${filter.subjectKey}`] = filter.subjectValue;
    if (after) p.after = after;
    return p;
  }, [filter]);
  // How many pages "Show more" has opened, for this filter.
  const [pages, setPages] = usePageState('ai.training.pages', { filter: '', n: 1 }, v => Boolean(v) && typeof v.filter === 'string' && Number.isInteger(v.n) && v.n >= 1);
  const filterKey = JSON.stringify(filter);
  const wanted = pages.filter === filterKey ? pages.n : 1;
  const asked = useRef(0);
  const load = useCallback(async () => {
    if (!status || !status.connected) return;
    asked.current += 1;
    const mine = asked.current;
    try {
      let list = [];
      let after = null;
      for (let i = 0; i < wanted; i += 1) {
        const r = await api.get('/ai/training/records', { params: params(after) }); // eslint-disable-line no-await-in-loop
        list = list.concat(r.data.records || []);
        after = r.data.next || null;
        if (!after) break;
      }
      if (mine !== asked.current) return;
      setRows(list);
      setNext(after);
      setError('');
    } catch (e) { if (mine === asked.current) setError(text(e)); }
  }, [api, params, status, wanted]);
  useEffect(() => { load(); }, [load]);
  const more = () => setPages({ filter: filterKey, n: wanted + 1 });
  // Typed filters are sent after a short pause.
  useEffect(() => {
    if (typed.marked_by === filter.marked_by && typed.subjectValue === filter.subjectValue) return undefined;
    const t = setTimeout(() => setFilter(f => ({ ...f, ...typed })), 400);
    return () => clearTimeout(t);
  }, [typed, filter.marked_by, filter.subjectValue, setFilter]);

  if (error && !status) return <div style={S.errorBanner}>{error}</div>;
  if (!status) return <div style={S.loading}>Loading...</div>;
  if (!status.connected) return <div style={S.warningBanner} data-testid="training-not-connected">{status.error}</div>;
  if (!rows) return <div style={S.loading}>Loading...</div>;
  const caseLabel = k => caseInfo(status.cases, k).label;
  const set = (k, v) => setFilter(f => ({ ...f, [k]: v }));
  const filtered = Object.values(filter).some(Boolean);

  return (
    <div>
      <p style={S.paragraph}>
        Images marked by people and instruments, kept by Nucleo for training and testing the AI. Check each record: validate it, correct it, or reject it.
        Records are never deleted.
      </p>
      {error && <div style={S.errorBanner}>{error}</div>}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', marginBottom: '10px' }}>
        <select style={S.field} aria-label="Case" value={filter.case} onChange={e => set('case', e.target.value)}>
          <option value="">All cases</option>
          {status.cases.map(c => { const i = caseInfo(status.cases, c); return <option key={i.key} value={i.key}>{i.label}</option>; })}
        </select>
        <select style={S.field} aria-label="Status" value={filter.status} onChange={e => set('status', e.target.value)}>
          <option value="">Any status</option>
          {STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
        </select>
        <input style={{ ...S.field, width: '120px' }} aria-label="App" placeholder="App" value={filter.app} onChange={e => set('app', e.target.value.trim())} />
        <input style={{ ...S.field, width: '140px' }} aria-label="Marked by" placeholder="Marked by" value={typed.marked_by} onChange={e => setTyped(t => ({ ...t, marked_by: e.target.value }))} />
        <input style={{ ...S.field, width: '110px' }} aria-label="Subject field" placeholder="Subject field" value={filter.subjectKey} onChange={e => set('subjectKey', e.target.value.trim())} />
        <input style={{ ...S.field, width: '140px' }} aria-label="Subject value" placeholder="value" value={typed.subjectValue} onChange={e => setTyped(t => ({ ...t, subjectValue: e.target.value }))} />
        {filtered && <button type="button" style={S.button(S.GREY)} onClick={() => { setTyped({ marked_by: '', subjectValue: '' }); setFilter(FILTER); }}>Clear</button>}
        <span style={S.small}>{rows.length} record{rows.length === 1 ? '' : 's'} shown{next ? ', more available' : ''}</span>
        <HelpIcon page="training" anchor="training-find" label="Finding records" />
      </div>

      {rows.length ? (
        <SortedTable
          coreApi={coreApi}
          rows={rows}
          rememberAs="ai.training.records"
          defaultSort={{ column: 'updated', direction: 'desc' }}
          wrapperStyle={{ maxHeight: '360px' }}
          testId="training-records"
          columns={{
            updated: { value: r => r.updated, type: 'date' }, case: r => caseLabel(r.case), subject: r => subjectText(r) || r.key,
            app: r => appOf(r), by: r => r.marked_by,
            images: { value: r => countOf(r, 'images', 'image_count'), type: 'number' }, marks: { value: r => countOf(r, 'marks', 'mark_count'), type: 'number' },
            score: { value: r => r.score, type: 'number' }, class: r => r.class, status: r => statusOf(r)
          }}
          head={HEAD.map(([key, label]) => ({ key, label, tip: <HelpTip tab="training" tipKey={`col_${key}`} anchor="training-find">{label}</HelpTip> }))}
          rowKey={r => r.id}
          renderRow={r => (
            <tr onClick={() => setSelected(r.id)} style={{ cursor: 'pointer', backgroundColor: r.id === selected ? S.tint(S.C.brand) : undefined }}>
              <td style={S.td}>{formatDateTime(r.updated)}</td><td style={S.td}>{caseLabel(r.case)}{r.complete === false ? ' (in progress)' : ''}</td>
              <td style={S.td}>{subjectText(r) || r.key || '-'}</td><td style={S.td}>{appOf(r) || '-'}</td>
              <td style={S.td}>{r.marked_by || '-'}</td><td style={S.td}>{countOf(r, 'images', 'image_count') ?? '-'}</td>
              <td style={S.td}>{countOf(r, 'marks', 'mark_count') ?? '-'}</td><td style={S.td}>{r.score ?? '-'}</td><td style={S.td}>{r.class || '-'}</td>
              <td style={S.td}><span style={S.chip(STATUS_COLOUR[statusOf(r)] || S.GREY)}>{statusOf(r)}</span></td>
            </tr>
          )}
        />
      ) : <div style={S.empty}>No records{filtered ? ' match this filter' : ' yet: they arrive from CrystalEye, Scouteum, TemControl and cremp through Nucleo'}.</div>}
      {next && <button type="button" style={{ ...S.button(S.BLUE), marginTop: '8px' }} onClick={more}>Show more</button>}

      {selected && (
        <TrainingRecord
          key={selected}
          coreApi={coreApi}
          id={selected}
          cases={status.cases}
          onClose={() => setSelected(null)}
          onChanged={load}
          onGone={() => setSelected(null)}
        />
      )}
    </div>
  );
}

export default TrainingTab;
