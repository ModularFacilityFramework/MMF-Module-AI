// Setup -> Tool servers: the separate programs (MCP servers) that give the AI
// more tools, for example PDBe or BioMCP. Add one, switch it on or off, remove
// it. Servers form families (PDBe API + PDBe Search = PDBe): each family is ONE
// tool of the AI, whose operations are the servers' tools; tick the family to
// put its tool in use. Persisted per user: the unsaved "add a server" form
// (ai.setup.toolServers.draft), which servers show their operations
// (ai.setup.toolServers.open) and the sort of each table.
import React, { useCallback, useEffect, useState } from 'react';
import SortedTable from './SortedTable';
import * as S from './styles';

const text = err => err.response?.data?.error || 'That did not work. Try again.';
const validDraft = v => v === null || (Boolean(v) && typeof v.name === 'string' && typeof v.url === 'string' && (v.group === undefined || typeof v.group === 'string'));
const validOpen = v => Array.isArray(v) && v.every(x => typeof x === 'string');
// "PDBe API" -> "pdbe_api": the short name the module uses inside
const keyOf = name => String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 's$1').slice(0, 20);
// the family a new server joins: typed, else the first word of its short name
const groupOf = form => keyOf(form.group) || keyOf(form.name).split('_')[0];
const LIGHT = {
  ok: { color: S.GREEN, text: 'answering' },
  error: { color: S.RED, text: 'not answering' },
  off: { color: S.GREY, text: 'switched off' }
};

function Light({ state }) {
  const l = LIGHT[state] || LIGHT.off;
  return (
    <span style={{ whiteSpace: 'nowrap' }}>
      <span aria-hidden="true" style={{ display: 'inline-block', width: '10px', height: '10px', borderRadius: '50%', backgroundColor: l.color, marginRight: '6px' }} />
      {l.text}
    </span>
  );
}

function ServerOperations({ coreApi, server }) {
  return (
    <div style={{ margin: '10px 0 18px' }} data-testid={`tools-of-${server.key}`}>
      <div style={{ fontSize: '13px', fontWeight: 600, margin: '0 0 6px' }}>
        {server.name}: {server.operations.length} operations of the tool "{server.family}"
      </div>
      {server.operations.length ? (
        <SortedTable
          coreApi={coreApi}
          rows={server.operations}
          rememberAs={`ai.setup.toolServers.tools.${server.key}`}
          wrapperStyle={{ maxHeight: '380px' }}
          columns={{ name: o => o.name, tool: o => o.tool, about: o => o.about }}
          head={[{ key: 'name', label: 'Operation' }, { key: 'tool', label: 'Server tool' }, { key: 'about', label: 'What it does' }]}
          rowKey={o => o.key}
          renderRow={o => (
            <tr>
              <td style={{ fontFamily: 'monospace', fontSize: '12px' }}>{o.name}</td>
              <td className="mff-muted" style={{ fontFamily: 'monospace', fontSize: '11px' }}>{o.tool}</td>
              <td className="mff-muted">{o.about || '-'}</td>
            </tr>
          )}
        />
      ) : <div className="mff-empty">{server.state === 'ok' ? 'This server offers no tools.' : 'Its tools are shown when the server answers.'}</div>}
    </div>
  );
}

function ToolServersPanel({ coreApi }) {
  const { api, usePageState } = coreApi;
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(null);
  const [draft, setDraft, resetDraft] = usePageState('ai.setup.toolServers.draft', null, validDraft);
  const [open, setOpen] = usePageState('ai.setup.toolServers.open', [], validOpen);

  const load = useCallback((fresh) => api.get('/ai/setup/tool-servers', { params: fresh ? { fresh: 1 } : {} })
    .then((r) => { setData(r.data); setError(''); })
    .catch(e => setError(text(e))), [api]);
  useEffect(() => { load(false); }, [load]);

  const act = async (fn) => {
    setBusy(true);
    try { await fn(); setError(''); return true; } catch (err) { setError(text(err)); return false; } finally { setBusy(false); load(false); }
  };

  if (!data) return error ? <div className="mff-error">{error}</div> : <div className="mff-loading">Loading...</div>;
  const canEdit = data.canEdit;
  const form = { group: '', ...(draft || { name: '', url: '' }) };
  const add = async () => {
    const ok = await act(() => api.post('/ai/setup/mcp-servers', { key: keyOf(form.name), name: form.name.trim(), url: form.url.trim(), group: groupOf(form) }));
    if (ok) resetDraft();
  };
  const toggleOpen = key => setOpen(o => (o.includes(key) ? o.filter(k => k !== key) : [...o, key]));
  const shown = data.servers.filter(s => open.includes(s.key)); // a removed server's open state is simply ignored
  const families = data.families || [];
  const famInUse = key => Boolean((families.find(f => f.key === key) || {}).inUse);
  const setFamilyUse = (key, use) => act(() => api.post(`/ai/setup/tool-servers/families/${key}`, { use }));

  return (
    <div>
      <div className="mff-note">
        <strong>What is a tool server?</strong> A separate program that gives the AI more tools, for example to look up protein
        structures (PDBe) or scientific articles and genes (BioMCP). Servers of one family (for example PDBe API and PDBe Search) are
        ONE tool of the AI: each tool of the servers is an operation of it, and the AI picks the operation it needs. Tick a family to
        offer its tool to the AI. Who may use each tool (Standard or Advanced level) is set on the Tools tab.
      </div>
      {error && <div className="mff-error">{error}</div>}

      {canEdit && draft && (
        <coreApi.ui.Dialog
          title="Add a server"
          onClose={() => resetDraft()}
          width={640}
          actions={(
            <>
              <button type="button" className={S.btn(S.GREY)} onClick={() => resetDraft()}>Cancel</button>
              <button type="button" className={S.btn(S.GREEN)} disabled={busy || !form.name.trim() || !form.url.trim()} onClick={add}>Add server</button>
            </>
          )}
        >
          <div data-testid="add-server" style={{ fontSize: '13px' }}>
            {error && <div className="mff-error">{error}</div>}
            <div className="mff-field">
              <label className="mff-label" htmlFor="ai-server-name">Name</label>
              <input id="ai-server-name" className="mff-input mff-input-block" placeholder="for example PDBe API" value={form.name} onChange={e => setDraft({ ...form, name: e.target.value })} />
            </div>
            <div className="mff-field">
              <label className="mff-label" htmlFor="ai-server-url">Address</label>
              <input id="ai-server-url" className="mff-input mff-input-block" placeholder="for example http://127.0.0.1:8901/api/" value={form.url} onChange={e => setDraft({ ...form, url: e.target.value })} />
            </div>
            <div className="mff-field">
              <label className="mff-label" htmlFor="ai-server-family">Tool family (optional)</label>
              <input id="ai-server-family" className="mff-input mff-input-block" value={form.group} onChange={e => setDraft({ ...form, group: e.target.value })} />
            </div>
            {form.name.trim() && (
              <div className="mff-meta" style={{ marginTop: '4px' }}>
                Short name used inside the module: {keyOf(form.name) || '(type a name with letters)'}.
                {' '}Its tools become operations of the tool family <strong>{groupOf(form) || '-'}</strong>
                {families.some(f => f.key === groupOf(form)) ? ' (an existing family: they join its one tool)' : ' (a new tool)'}.
                {' '}By default the family is the first word of the short name.
              </div>
            )}
          </div>
        </coreApi.ui.Dialog>
      )}

      <div className="mff-box-title" style={{ marginTop: 0 }}>
        Servers{' '}
        {canEdit && <button type="button" className={S.btn(S.GREEN)} onClick={() => setDraft({ name: '', url: '', group: '' })}>Add a server</button>}{' '}
        <button type="button" className={S.btn(S.GREY)} disabled={busy} onClick={() => load(true)}>Check again</button>
      </div>
      {data.servers.length ? (
        <SortedTable
          coreApi={coreApi}
          rows={data.servers}
          rememberAs="ai.setup.toolServers.servers"
          testId="tool-servers"
          columns={{
            state: s => LIGHT[s.state].text, name: s => s.name, url: s => s.url, family: s => s.family,
            tools: { value: s => s.toolCount, type: 'number' }, inUse: { value: s => (famInUse(s.group) ? 1 : 0), type: 'number' }
          }}
          head={[
            { key: 'state', label: 'Status' }, { key: 'name', label: 'Name' }, { key: 'url', label: 'Address' },
            { key: 'family', label: 'Tool (family)' }, { key: 'tools', label: 'Operations' }, { key: 'inUse', label: 'In use' }, { key: 'actions', label: '' }
          ]}
          rowKey={s => s.key}
          renderRow={s => (
            <tr data-testid={`server-${s.key}`}>
              <td><Light state={s.state} />{s.error && <div className="mff-meta">{s.error}</div>}</td>
              <td>{s.name}</td>
              <td style={{ fontFamily: 'monospace', fontSize: '12px' }}>{s.url}</td>
              <td>{s.family} <span className="mff-meta" style={{ fontFamily: 'monospace' }}>({s.group})</span></td>
              <td>{s.enabled ? s.toolCount : '-'}</td>
              <td>
                <input
                  type="checkbox"
                  aria-label={`Use the tool ${s.family}`}
                  data-testid={`use-${s.key}`}
                  disabled={!canEdit || busy || !s.enabled || !families.some(f => f.key === s.group)}
                  checked={famInUse(s.group)}
                  onChange={e => setFamilyUse(s.group, e.target.checked)}
                />
              </td>
              <td style={{ whiteSpace: 'nowrap' }}><div className="mff-toolbar">
                <button type="button" className={S.btn(S.BLUE)} onClick={() => toggleOpen(s.key)}>{open.includes(s.key) ? 'Hide operations' : 'Show operations'}</button>
                {canEdit && (s.enabled
                  ? <button type="button" className={S.btn(S.GREY)} disabled={busy} onClick={() => act(() => api.post(`/ai/setup/mcp-servers/${s.key}/enabled`, { enabled: false }))}>Disable</button>
                  : <button type="button" className={S.btn(S.GREEN)} disabled={busy} onClick={() => act(() => api.post(`/ai/setup/mcp-servers/${s.key}/enabled`, { enabled: true }))}>Enable</button>)}
                {canEdit && removing !== s.key && <button type="button" className={S.btn(S.RED)} onClick={() => setRemoving(s.key)}>Remove…</button>}
                {canEdit && removing === s.key && (
                  <>
                    <span className="mff-meta">Remove {s.name}? </span>
                    <button type="button" className={S.btn(S.RED)} disabled={busy} onClick={() => { setRemoving(null); act(() => api.delete(`/ai/setup/mcp-servers/${s.key}`)); }}>Remove</button>
                    <button type="button" className={S.btn(S.GREY)} onClick={() => setRemoving(null)}>Keep</button>
                  </>
                )}
              </div></td>
            </tr>
          )}
        />
      ) : <div className="mff-empty">No tool servers yet.</div>}

      {shown.map(s => <ServerOperations key={s.key} coreApi={coreApi} server={s} />)}
    </div>
  );
}

export default ToolServersPanel;
