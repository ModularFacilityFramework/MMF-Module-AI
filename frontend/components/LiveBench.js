// Setup -> Benchmark -> Live skills: the live-turn benchmark (backend lib/liveBench.js). Each case
// is one camera frame with the instrument's measurements and the expected answer; a run asks the
// loaded model every case once. The chosen skill, thinking mode, open run and open section persist
// (ai.setup.livebench.view).
import React, { useCallback, useEffect, useState } from 'react';
import SortedTable from './SortedTable';
import * as S from './styles';
import { formatDateTime } from './dates';

const text = err => err.response?.data?.error || 'That did not work. Try again.';
const THINK = { off: 'Thinking off (every step)', low: 'Thinking low (Qwen4 only; others think fully)', on: 'Thinking on (plan and final check)' };
const VIEW = { open: false, skill: '', source: 'module', think: 'off', runId: null };
const validView = v => Boolean(v) && typeof v.open === 'boolean' && typeof v.skill === 'string' && Object.keys(THINK).includes(v.think)
  && (v.runId === null || Number.isInteger(v.runId)) && (v.source === undefined || ['module', 'saved'].includes(v.source));
const SOURCE = { module: 'cases', saved: 'saved records' };
const choiceOf = s => `${s.skill}|${s.source}`;
const choiceLabel = s => (s.source === 'saved' ? `${s.skill} (saved ${s.label} records from the training-data store)` : `${s.skill} (${s.cases} ${s.label} cases)`);
const sec = ms => (ms === null || ms === undefined ? '-' : `${(ms / 1000).toFixed(2)} s`);

function Cases({ coreApi, run }) {
  return (
    <SortedTable
      coreApi={coreApi}
      rows={run.results}
      rememberAs="ai.setup.livebench.cases"
      columns={{
        case: r => r.case,
        result: { value: r => (r.pass ? 1 : 0), type: 'number' },
        action: r => r.answer || (r.action ? r.action.type : ''),
        time: { value: r => r.ms, type: 'number' }
      }}
      head={[{ key: 'case', label: 'Case' }, { key: 'result', label: 'Result' }, { key: 'action', label: 'Answer' }, { key: 'time', label: 'Time' }]}
      rowKey={r => r.case}
      renderRow={r => (
        <tr>
          <td style={S.td}>{r.case}<div style={S.small}>{r.note}{Number.isFinite(r.off_px) ? `; ${r.off_px} px from the operator's point` : ''}</div></td>
          <td style={S.td}><span style={S.chip(r.pass ? S.GREEN : S.RED)}>{r.pass ? 'pass' : 'fail'}</span> {r.why}</td>
          <td style={S.td}>
            {r.answer || (r.action ? `${r.action.type}${r.action.dx || r.action.dy ? ` (${r.action.dx}, ${r.action.dy} px)` : ''}` : '-')}
            {r.done ? ', done' : ''}{r.stop_reason ? `, ${r.stop_reason}` : ''}
          </td>
          <td style={S.td}>{sec(r.ms)}</td>
        </tr>
      )}
    />
  );
}

function LiveBench({ coreApi }) {
  const { api, usePageState } = coreApi;
  const [view, setView] = usePageState('ai.setup.livebench.view', VIEW, validView);
  const set = patch => setView(v => ({ ...v, ...patch }));
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(() => api.get('/ai/setup/live-bench').then(r => setData(r.data)).catch(e => setError(text(e))), [api]);
  useEffect(() => { if (view.open) load(); }, [view.open, load]);

  const header = (
    <div style={{ ...S.heading, cursor: 'pointer' }} onClick={() => set({ open: !view.open })}>
      {view.open ? '▾' : '▸'} Live skills (camera)
    </div>
  );
  if (!view.open) return header;
  if (!data) return <div>{header}{error ? <div style={S.errorBanner}>{error}</div> : <div style={S.loading}>Loading...</div>}</div>;

  // A saved choice that no longer exists falls back to the first one.
  const chosen = data.skills.find(s => s.skill === view.skill && s.source === (view.source || 'module')) || data.skills[0] || null;
  const skill = chosen ? chosen.skill : '';
  const source = chosen ? chosen.source : 'module';
  const runIt = async () => {
    setBusy(true); setError('');
    try {
      const r = await api.post('/ai/setup/live-bench', { skill, source, think: view.think });
      await load();
      set({ runId: r.data.id });
    } catch (e) { setError(text(e)); } finally { setBusy(false); }
  };
  const run = data.runs.find(r => r.id === view.runId) || null;

  return (
    <div data-testid="live-bench">
      {header}
      <p style={S.paragraph}>
        Each case is one camera frame with the instrument's own measurements and the answer the skill should give.
        A run asks the loaded model every case once, as the first turn of a live session. Saved records are pictures
        an instrument saved in the training-data store, with the operator's marks as the expected answer (the newest 50).
      </p>
      {!data.skills.length ? <div style={S.empty}>No live skill has benchmark cases.</div> : (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', marginBottom: '10px' }}>
          <select style={S.field} aria-label="Live skill" value={chosen ? choiceOf(chosen) : ''} onChange={(e) => { const [k, src] = e.target.value.split('|'); set({ skill: k, source: src }); }}>
            {data.skills.map(s => <option key={choiceOf(s)} value={choiceOf(s)}>{choiceLabel(s)}</option>)}
          </select>
          <select style={S.field} aria-label="Thinking" value={view.think} onChange={e => set({ think: e.target.value })}>
            {Object.entries(THINK).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          {data.canRun
            ? <button type="button" style={S.button(S.BLUE, busy || data.running)} disabled={busy || data.running} onClick={runIt}>{busy ? 'Running...' : 'Run on the loaded model'}</button>
            : <span style={S.small}>Running needs the page "Switch the AI model and run benchmarks" on core's Access page.</span>}
        </div>
      )}
      {error && <div style={S.errorBanner}>{error}</div>}
      {data.runs.length > 0 && (
        <SortedTable
          coreApi={coreApi}
          rows={data.runs}
          rememberAs="ai.setup.livebench.runs"
          defaultSort={{ column: 'when', direction: 'desc' }}
          columns={{
            when: { value: r => r.at, type: 'date' },
            skill: r => `${r.skill} ${r.source || ''}`,
            model: r => r.keyword,
            think: r => r.think,
            passed: { value: r => (r.cases ? r.passed / r.cases : null), type: 'number' },
            median: { value: r => r.medianMs, type: 'number' },
            p95: { value: r => r.p95Ms, type: 'number' }
          }}
          head={[{ key: 'when', label: 'When' }, { key: 'skill', label: 'Skill' }, { key: 'model', label: 'Model' }, { key: 'think', label: 'Thinking' },
            { key: 'passed', label: 'Passed' }, { key: 'median', label: 'Median time' }, { key: 'p95', label: '95 % within' }]}
          rowKey={r => r.id}
          renderRow={r => (
            <tr style={{ cursor: 'pointer', ...(r.id === view.runId ? { fontWeight: 600 } : {}) }} onClick={() => set({ runId: r.id === view.runId ? null : r.id })}>
              <td style={S.td}>{formatDateTime(r.at)}</td>
              <td style={S.td}>{r.skill}{r.source === 'saved' ? <div style={S.small}>{SOURCE.saved}</div> : null}</td>
              <td style={S.td}>{r.keyword || '-'}</td>
              <td style={S.td}>{r.think}</td>
              <td style={S.td}>{r.passed} of {r.cases}</td>
              <td style={S.td}>{sec(r.medianMs)}</td>
              <td style={S.td}>{sec(r.p95Ms)}</td>
            </tr>
          )}
        />
      )}
      {run && <div style={{ marginTop: '10px' }}><div style={S.small}>Cases of the run of {formatDateTime(run.at)}{run.by ? `, started by ${run.by}` : ''}:</div><Cases coreApi={coreApi} run={run} /></div>}
    </div>
  );
}

export default LiveBench;
