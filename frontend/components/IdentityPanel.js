// Setup -> Identity: who the AI is and its field, a text put in the system prompt of
// every chat (backend/lib/identity.js). Every save is a version; an earlier one can be
// shown and restored. The unsaved draft and the open history persist per user.
import React, { useCallback, useEffect, useState } from 'react';
import SortedTable from './SortedTable';
import * as S from './styles';
import { formatDateTime } from './dates';
import useHold from './holdReload';

const text = err => err.response?.data?.error || 'That did not work. Try again.';
// A button greyed out while it cannot be used.
const btn = (colour, off) => ({ ...S.button(colour), ...(off ? { opacity: 0.45, cursor: 'default' } : {}) });
const mono = { fontFamily: 'SFMono-Regular, Consolas, monospace', fontSize: '12px' };

function IdentityPanel({ coreApi }) {
  const { api, usePageState } = coreApi;
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  // The draft survives leaving the page and reloads; null = no change.
  const [draft, setDraft] = usePageState('ai.setup.identity.draft', null, v => v === null || typeof v === 'string');
  const [historyOpen, setHistoryOpen] = usePageState('ai.setup.identity.historyOpen', false, [true, false]);
  const [shown, setShown] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const changed = draft !== null && data && draft !== data.text;
  useHold(coreApi, Boolean(changed), 'an unsaved identity text');

  const load = useCallback(() => api.get('/ai/setup/identity').then((r) => { setData(r.data); setError(''); }).catch(e => setError(text(e))), [api]);
  useEffect(() => { load(); }, [load]);
  // A draft equal to the saved text is no draft.
  useEffect(() => { if (data && draft !== null && draft === data.text) setDraft(null); }, [data, draft, setDraft]);

  const save = async (value, reset) => {
    setBusy(true);
    try {
      const r = await api.put('/ai/setup/identity', { text: value, ...(reset ? { reset: true } : {}) });
      setDraft(null); setNotice(`Saved as version ${r.data.version}. It applies to the next question in every chat.`);
      await load();
    } catch (e) { setError(text(e)); } finally { setBusy(false); }
  };
  const show = v => api.get(`/ai/setup/identity/versions/${v}`).then(r => setShown(r.data.version)).catch(e => setError(text(e)));
  const restore = async (v) => {
    setBusy(true);
    try {
      const r = await api.post(`/ai/setup/identity/versions/${v}/restore`);
      setConfirm(null); setShown(null); setDraft(null); setNotice(`Version ${v} restored as version ${r.data.version}.`);
      await load();
    } catch (e) { setError(text(e)); } finally { setBusy(false); }
  };

  if (!data) return error ? <div style={S.errorBanner}>{error}</div> : <div style={S.loading}>Loading...</div>;
  const value = draft !== null ? draft : data.text;
  const latest = data.versions.length ? Math.max(...data.versions.map(v => v.version)) : null;
  return (
    <div data-testid="identity-panel">
      <div style={S.heading}>Who the AI is (in every chat)</div>
      <div style={{ ...S.small, marginBottom: '8px' }}>
        This text is put in the system prompt of every chat, for every model, before the model's own prompt (Model tab).
        It says who the AI is, its field, what to decline and the order of work. For developers and administrators this is added:
        <i> {data.advancedNote}</i>
      </div>
      {error && <div style={S.errorBanner}>{error}</div>}
      {notice && <div style={S.successBanner}>{notice}</div>}
      <div style={S.small}>
        {data.version ? `In use: version ${data.version}, saved ${formatDateTime(data.savedAt)} by ${data.savedBy || 'unknown'}${data.isDefault ? ' (the default text)' : ''}.` : 'In use: the default text (never changed).'}
        {changed && <b style={{ color: '#b02a37' }}> Not saved yet.</b>}
      </div>
      <textarea
        aria-label="Identity text" style={{ ...S.field, ...mono, width: '100%', minHeight: '260px', boxSizing: 'border-box', marginTop: '4px' }}
        value={value} readOnly={!data.canEdit} maxLength={data.max}
        onChange={e => setDraft(e.target.value)}
      />
      <div style={S.small}>{value.length} / {data.max} characters</div>
      {data.canEdit && (
        <div style={{ marginTop: '6px' }}>
          <button type="button" style={btn(S.GREEN, busy || !changed)} disabled={busy || !changed} onClick={() => save(value, false)}>Save</button>{' '}
          <button type="button" style={btn(S.GREY, busy || !changed)} disabled={busy || !changed} onClick={() => setDraft(null)}>Undo changes</button>{' '}
          <button type="button" style={btn(S.BLUE, busy || data.text === data.defaultText)} disabled={busy || data.text === data.defaultText}
            onClick={() => { if (window.confirm('Go back to the text that comes with the module? The current text stays in the History.')) save(data.defaultText, true); }}>Back to the default</button>
        </div>
      )}

      <div style={{ ...S.heading, cursor: 'pointer', marginTop: '14px' }} onClick={() => setHistoryOpen(o => !o)}>
        {historyOpen ? '▾' : '▸'} History (saved versions: {data.versions.length})
      </div>
      {historyOpen && (data.versions.length ? (
        <SortedTable
          coreApi={coreApi}
          rows={data.versions}
          rememberAs="ai.setup.identity.versions"
          defaultSort={{ column: 'version', direction: 'desc' }}
          wrapperStyle={{ maxHeight: '260px' }}
          columns={{ version: { value: v => v.version, type: 'number' }, saved: { value: v => v.savedAt, type: 'date' }, by: v => v.savedBy, change: v => v.action, size: { value: v => v.chars, type: 'number' } }}
          head={[{ key: 'version', label: 'Version' }, { key: 'saved', label: 'Saved' }, { key: 'by', label: 'By' }, { key: 'change', label: 'Change' }, { key: 'size', label: 'Characters' }, { key: 'actions', label: '' }]}
          rowKey={v => v.version}
          renderRow={v => (
            <tr>
              <td style={S.td}>{v.version}{v.version === latest ? ' (in use)' : ''}</td>
              <td style={S.td}>{formatDateTime(v.savedAt)}</td><td style={S.td}>{v.savedBy}</td><td style={S.td}>{v.action}</td><td style={S.td}>{v.chars}</td>
              <td style={S.td}>
                <button type="button" style={S.button(shown && shown.version === v.version ? S.BLUE : S.GREY)} onClick={() => (shown && shown.version === v.version ? setShown(null) : show(v.version))}>Show</button>{' '}
                {data.canEdit && v.version !== latest && (confirm === v.version
                  ? <><button type="button" style={S.button(S.GREEN)} disabled={busy} onClick={() => restore(v.version)}>Yes, restore {v.version}</button> <button type="button" style={S.button(S.GREY)} onClick={() => setConfirm(null)}>No</button></>
                  : <button type="button" style={S.button(S.BLUE)} onClick={() => setConfirm(v.version)}>Restore</button>)}
              </td>
            </tr>
          )}
        />
      ) : <div style={S.empty}>No saved versions yet: the default text is in use. The first save keeps the default as version 1.</div>)}
      {historyOpen && shown && (
        <div style={{ marginTop: '8px' }} data-testid="identity-version">
          <div style={S.small}>Version {shown.version}, saved {formatDateTime(shown.savedAt)} ({shown.action}). Read-only.</div>
          <pre style={{ ...mono, whiteSpace: 'pre-wrap', background: '#f8f9fa', border: '1px solid #dee2e6', padding: '8px', maxHeight: '320px', overflow: 'auto' }}>{shown.content}</pre>
        </div>
      )}
    </div>
  );
}

export default IdentityPanel;
