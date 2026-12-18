// Setup -> Identity: who the AI is and its field, a text put in the system prompt of
// every chat (backend/lib/identity.js). Every save is a version; an earlier one can be
// shown and restored. The unsaved draft and the open history persist per user.
import React, { useCallback, useEffect, useState } from 'react';
import SortedTable from './SortedTable';
import * as S from './styles';
import { formatDateTime } from './dates';

const text = err => err.response?.data?.error || 'That did not work. Try again.';
// A button greyed out while it cannot be used.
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
  const [shownVersion, setShownVersion] = usePageState('ai.setup.identity.shown', 0, v => Number.isInteger(v));
  useEffect(() => {
    if (!shownVersion) { setShown(null); return; }
    api.get(`/ai/setup/identity/versions/${shownVersion}`).then(r => setShown(r.data.version)).catch(() => setShownVersion(0));
  }, [api, shownVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const changed = draft !== null && data && draft !== data.text;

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
  const restore = async (v) => {
    setBusy(true);
    try {
      const r = await api.post(`/ai/setup/identity/versions/${v}/restore`);
      setShownVersion(0); setDraft(null); setNotice(`Version ${v} restored as version ${r.data.version}.`);
      await load();
    } catch (e) { setError(text(e)); } finally { setBusy(false); }
  };

  if (!data) return error ? <div className="mff-error">{error}</div> : <div className="mff-loading">Loading...</div>;
  const value = draft !== null ? draft : data.text;
  const latest = data.versions.length ? Math.max(...data.versions.map(v => v.version)) : null;
  return (
    <div data-testid="identity-panel">
      <div className="mff-box-title">Who the AI is (in every chat)</div>
      <div className="mff-meta" style={{ marginBottom: '8px' }}>
        This text is put in the system prompt of every chat, for every model, before the model's own prompt (Model tab).
        It says who the AI is, its field, what to decline and the order of work. For developers and administrators this is added:
        <i> {data.advancedNote}</i>
      </div>
      {error && <div className="mff-error">{error}</div>}
      {notice && <div className="mff-ok">{notice}</div>}
      <div className="mff-meta">
        {data.version ? `In use: version ${data.version}, saved ${formatDateTime(data.savedAt)} by ${data.savedBy || 'unknown'}${data.isDefault ? ' (the default text)' : ''}.` : 'In use: the default text (never changed).'}
        {changed && <b style={{ color: S.C.ink, background: S.tint(S.C.warn, 30), padding: '0 4px', borderRadius: '3px' }}> Not saved yet.</b>}
      </div>
      <textarea
        aria-label="Identity text" className="mff-input" style={{ ...mono, width: '100%', minHeight: '260px', boxSizing: 'border-box', marginTop: '4px' }}
        value={value} readOnly={!data.canEdit} maxLength={data.max}
        onChange={e => setDraft(e.target.value)}
      />
      <div className="mff-meta">{value.length} / {data.max} characters</div>
      {data.canEdit && (
        <div className="mff-toolbar" style={{ marginTop: '6px' }}>
          <button type="button" className={S.btn(S.GREEN)} disabled={busy || !changed} onClick={() => save(value, false)}>Save</button>{' '}
          <button type="button" className={S.btn(S.GREY)} disabled={busy || !changed} onClick={() => setDraft(null)}>Undo changes</button>{' '}
          <button type="button" className={S.btn(S.BLUE)} disabled={busy || data.text === data.defaultText}
            title="The current text stays in the History" onClick={() => save(data.defaultText, true)}>Back to the default</button>
        </div>
      )}

      <div className="mff-box-title" style={{ cursor: 'pointer', marginTop: '14px' }} onClick={() => setHistoryOpen(o => !o)}>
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
              <td>{v.version}{v.version === latest ? ' (in use)' : ''}</td>
              <td>{formatDateTime(v.savedAt)}</td><td>{v.savedBy}</td><td>{v.action}</td><td>{v.chars}</td>
              <td><div className="mff-toolbar">
                <button type="button" className={S.btn(shown && shown.version === v.version ? S.BLUE : S.GREY)} onClick={() => setShownVersion(shownVersion === v.version ? 0 : v.version)}>Show</button>{' '}
                {data.canEdit && v.version !== latest && <button type="button" className={S.btn(S.BLUE)} disabled={busy} onClick={() => restore(v.version)}>Restore</button>}
              </div></td>
            </tr>
          )}
        />
      ) : <div className="mff-empty">No saved versions yet: the default text is in use. The first save keeps the default as version 1.</div>)}
      {historyOpen && shown && (
        <div style={{ marginTop: '8px' }} data-testid="identity-version">
          <div className="mff-meta">Version {shown.version}, saved {formatDateTime(shown.savedAt)} ({shown.action}). Read-only.</div>
          <pre className="mff-pre" style={{ ...mono, whiteSpace: 'pre-wrap', maxHeight: '320px' }}>{shown.content}</pre>
        </div>
      )}
    </div>
  );
}

export default IdentityPanel;
