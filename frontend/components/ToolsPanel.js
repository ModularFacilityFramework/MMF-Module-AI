// Setup -> Tools: what the AI can use besides writing text. One row per tool: its name, its
// state and only the buttons that apply; what it does and who may use it open under the row.
// Search, filter, sort, open rows and sections persist (ai.setup.tools.*).
import React, { useCallback, useEffect, useState } from 'react';
import Overview from './Overview';
import SortedTable from './SortedTable';
import * as S from './styles';
import { formatDateTime } from './dates';

const text = err => err.response?.data?.error || 'That did not work. Try again.';
const SHOW = [['all', 'All'], ['installed', 'Installed'], ['catalogue', 'Not installed']];
const validFilter = v => Boolean(v) && typeof v.search === 'string' && SHOW.some(s => s[0] === v.show) && (v.source === undefined || typeof v.source === 'string');
// The two AI levels (core's roles decide): earlier stored values are read as one of them.
const LEVELS = [['standard', 'Standard: everyone'], ['advanced', 'Advanced: developers and administrators']];
const validOpen = v => Array.isArray(v) && v.every(x => typeof x === 'string');
const levelOf = a => (['staff', 'developer', 'developer-admin', 'advanced'].includes(a) ? 'advanced' : 'standard');
const RISK = { 'reads only': S.GREEN, 'makes new files': S.BLUE, 'reads your MFF data': 'warning', 'reaches the internet': S.RED };

// A tool's state, shortest first: planned, not installed, off, on.
const STATUS = {
  on: { label: 'on', color: S.GREEN, order: 0 },
  off: { label: 'installed, off', color: S.GREY, order: 1 },
  catalogue: { label: 'not installed', color: S.BLUE, order: 2 },
  planned: { label: 'planned', color: S.GREY, order: 3 }
};
const statusOf = t => (!t.available ? 'planned' : (!t.installed ? 'catalogue' : (t.enabled ? 'on' : 'off')));

// The buttons that fit the tool's state; nothing else.
function Actions({ tool, data, act }) {
  if (!data.canEdit || !tool.available) return null;
  if (!tool.installed) return <button type="button" className={S.btn(S.GREEN)} onClick={() => act(tool, { action: 'install' })}>Install</button>;
  return (
    <div className="mff-toolbar" style={{ flexWrap: 'nowrap' }}>
      <button type="button" className={S.btn(tool.enabled ? S.GREY : S.BLUE)} onClick={() => act(tool, { action: tool.enabled ? 'disable' : 'enable' })}>
        {tool.enabled ? 'Switch off' : 'Switch on'}
      </button>{' '}
      <button type="button" className={S.btn(S.RED)} onClick={() => act(tool, { action: 'remove' })}>Remove</button>
    </div>
  );
}

// What the tool does and its settings, shown only when the row is opened.
function Details({ tool, data, act }) {
  return (
    <div style={{ padding: '4px 0 8px 0' }} data-testid={`tool-details-${tool.key}`}>
      <p className="mff-muted" style={{ margin: '0 0 4px 0' }}>{tool.what}</p>
      <div className="mff-meta">Example: "{tool.example}"</div>
      <div className="mff-meta">What it can see: {tool.sees}</div>
      {tool.needs && <div className="mff-meta">What it needs: {tool.needs}</div>}
      <div className="mff-meta" data-testid={`kind-${tool.key}`}>
        {tool.kind === 'direct'
          ? <><span className={S.chipClass(S.RED)}>Direct</span> direct access to a database or server: advanced level only, always.</>
          : <><span className={S.chipClass(S.GREEN)}>Service</span> {tool.forModel ? 'gives the AI only the asker\'s own, filtered data or public data.' : 'a feature of the chat, not given to the AI.'}</>}
      </div>
      {tool.mcp && <div className="mff-meta">From the tool servers {tool.mcp.servers.map(x => x.name).join(', ')} ({tool.mcp.operations} operations).</div>}
      {tool.installed && (
        <div className="mff-meta" style={{ marginTop: '4px' }}>
          Who may use it: {tool.roles.length ? '' : 'everyone with access to the chat. '}
          {data.roles.map(r => (
            <label key={r} style={{ marginRight: '10px', whiteSpace: 'nowrap' }}>
              <input
                type="checkbox"
                disabled={!data.canEdit}
                checked={tool.roles.includes(r)}
                onChange={e => act(tool, { action: 'roles', roles: e.target.checked ? [...tool.roles, r] : tool.roles.filter(x => x !== r) })}
              /> {r.replace(/_/g, ' ')}
            </label>
          ))}
          {!tool.roles.length && '(tick roles to restrict it)'}
        </div>
      )}
    </div>
  );
}

function ToolRow({ tool, data, act, isOpen, toggle }) {
  const st = STATUS[statusOf(tool)];
  return (
    <>
      <tr data-testid={`tool-${tool.key}`}>
        <td style={{ cursor: 'pointer' }} onClick={toggle} title={isOpen ? 'Hide the details' : 'Show the details'}>
          {isOpen ? '▾' : '▸'} {tool.name}{tool.mcp && <> <span className={S.chipClass(S.INFO)}>MCP</span></>}
        </td>
        <td><span className={S.chipClass(st.color)}>{st.label}</span></td>
        <td><span className={S.chipClass(RISK[tool.risk] || S.GREY)}>{tool.risk}</span></td>
        <td>
          {tool.installed ? (
            <select className="mff-input" aria-label={`Level of ${tool.name}`} disabled={!data.canEdit || tool.kind === 'direct'} value={tool.kind === 'direct' ? 'advanced' : levelOf(tool.audience)} onChange={e => act(tool, { action: 'audience', audience: e.target.value })}>
              {LEVELS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          ) : '-'}
        </td>
        <td><Actions tool={tool} data={data} act={act} /></td>
      </tr>
      {isOpen && <tr><td  colSpan={5}><Details tool={tool} data={data} act={act} /></td></tr>}
    </>
  );
}

function ToolsPanel({ coreApi }) {
  const { api, usePageState } = coreApi;
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = usePageState('ai.setup.tools.filter', { search: '', show: 'all', source: 'all' }, validFilter);
  const [logOpen, setLogOpen] = usePageState('ai.setup.tools.logOpen', false, [true, false]);
  const [openRows, setOpenRows] = usePageState('ai.setup.tools.openRows', [], validOpen);
  const toggleRow = key => setOpenRows(o => (o.includes(key) ? o.filter(k => k !== key) : [...o, key]));
  const [open, setOpen] = usePageState('ai.setup.tools.sections', { docs: false, uses: false }, v => Boolean(v) && typeof v.docs === 'boolean' && typeof v.uses === 'boolean');

  const load = useCallback(() => api.get('/ai/setup/tools').then(r => setData(r.data)).catch(e => setError(text(e))), [api]);
  useEffect(() => { load(); }, [load]);

  const act = async (tool, body) => {
    try {
      await api.post(`/ai/setup/tools/${tool.key}`, body);
      setError('');
    } catch (err) { setError(text(err)); }
    load();
  };

  if (!data) return error ? <div className="mff-error">{error}</div> : <div className="mff-loading">Loading...</div>;
  const q = filter.search.trim().toLowerCase();
  const servers = data.mcpServers || [];
  // a source that no longer exists falls back to all
  const source = filter.source && (filter.source === 'builtin' || servers.some(sv => sv.key === filter.source)) ? filter.source : 'all';
  const match = t => (!q || `${t.name} ${t.what} ${t.example}`.toLowerCase().includes(q))
    && (filter.show === 'all' || (filter.show === 'installed') === t.installed)
    && (source === 'all' || (source === 'builtin' ? !t.mcp : t.mcp && t.mcp.servers.some(x => x.key === source)));

  const shown = data.tools.filter(match);
  const nameOf = key => (data.tools.find(t => t.key === key) || { name: key }).name;

  return (
    <div>
      <div className="mff-note">
        A tool lets the AI do something besides writing text. It runs inside MFF as the person asking. "Install" downloads nothing.
        Open a row for what the tool does and who may use it.
      </div>
      <Overview title="What the AI can do" items={data.overview} coreApi={coreApi} stateKey="ai.setup.tools.overviewOpen" defaultOpen={false} />
      {!data.loadedCanUse && (
        <div className="mff-warning">
          {data.loadedModel ? `The loaded model (${data.loadedModel}) cannot use tools.` : 'No model is loaded.'} Tools work with: {data.capableModels.join(', ') || 'none'}.
        </div>
      )}
      {error && <div className="mff-error">{error}</div>}
      <div style={{ marginBottom: '12px' }}>
        <input type="search" className="mff-input" placeholder="Search tools" aria-label="Search tools" value={filter.search} onChange={e => setFilter(f => ({ ...f, search: e.target.value }))} />{' '}
        <select className="mff-input" aria-label="Show" value={filter.show} onChange={e => setFilter(f => ({ ...f, show: e.target.value }))}>
          {SHOW.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>{' '}
        <select className="mff-input" aria-label="Source" value={source} onChange={e => setFilter(f => ({ ...f, source: e.target.value }))}>
          <option value="all">All sources</option>
          <option value="builtin">Built into this module</option>
          {servers.map(sv => <option key={sv.key} value={sv.key}>MCP: {sv.name}</option>)}
        </select>
      </div>
      {shown.length ? (
        <SortedTable
          coreApi={coreApi}
          rows={shown}
          rememberAs="ai.setup.tools.list"
          search={false}
          defaultSort={{ column: 'status', direction: 'asc' }}
          testId="tools-table"
          columns={{
            name: t => t.name,
            status: { value: t => STATUS[statusOf(t)].order, type: 'number' },
            risk: t => t.risk,
            level: t => (t.installed ? (t.kind === 'direct' ? 'advanced' : levelOf(t.audience)) : '')
          }}
          head={[{ key: 'name', label: 'Tool' }, { key: 'status', label: 'Status' }, { key: 'risk', label: 'What it does' }, { key: 'level', label: 'Level' }, { key: 'actions', label: '' }]}
          rowKey={t => t.key}
          renderRow={t => <ToolRow tool={t} data={data} act={act} isOpen={openRows.includes(t.key)} toggle={() => toggleRow(t.key)} />}
        />
      ) : <div className="mff-empty">No tools{q ? ' that match' : ''}.</div>}
      <div className="mff-meta" style={{ margin: '14px 0' }}>
        Tool servers (PDBe, BioMCP, ...) are added, switched on or off, and their tools ticked on the <strong>Tool servers</strong> tab.
        Their tools also appear above, to set who may use them.
      </div>
      <div className="mff-box-title" style={{ cursor: 'pointer' }} onClick={() => setOpen(o => ({ ...o, docs: !o.docs }))}>
        {open.docs ? '▾' : '▸'} MFF docs the AI can read{data.docs ? ` (${data.docs.length}, from ${data.docsSource === 'core' ? 'core' : 'MODULE_AI_DOCS_DIR'})` : ': not available here'}
      </div>
      {!data.docs && data.tools.some(t => ['docs_index', 'search_docs', 'read_doc'].includes(t.key) && t.installed) && (
        <div className="mff-warning">
          The MFF docs are not available on this server, so the AI cannot look anything up in them and says so when asked.
          They come from core's documentation (coreApi.docs: the MFF-Module-Help-Documentation repo), or from MODULE_AI_DOCS_DIR.
        </div>
      )}
      {open.docs && (!data.docs ? <div className="mff-empty">The MFF docs are not available on this server: core has no docs (coreApi.docs) and MODULE_AI_DOCS_DIR is not set.</div> : (
        <SortedTable
          coreApi={coreApi}
          rows={data.docs}
          rememberAs="ai.setup.tools.docs"
          wrapperStyle={{ maxHeight: '320px' }}
          columns={{ name: d => d.name, area: d => d.area, audience: d => levelOf(d.audience), summary: d => d.summary }}
          head={[{ key: 'name', label: 'Doc' }, { key: 'area', label: 'Area' }, { key: 'audience', label: 'Level' }, { key: 'summary', label: 'What it covers' }]}
          rowKey={d => d.name}
          renderRow={d => (
                <tr>
                  <td style={{ fontFamily: 'monospace', fontSize: '12px' }}>{d.name}</td><td>{d.area}</td>
                  <td>{levelOf(d.audience) === 'advanced' ? 'advanced' : 'standard (everyone)'}{!d.indexed && <div className="mff-meta">not in INDEX.json: default</div>}</td><td className="mff-muted">{d.summary}</td>
                </tr>
          )}
        />
      ))}
      <div className="mff-box-title" style={{ cursor: 'pointer' }} onClick={() => setOpen(o => ({ ...o, uses: !o.uses }))}>{open.uses ? '▾' : '▸'} Tools used in answers</div>
      {open.uses && (data.uses.length ? (
        <SortedTable
          coreApi={coreApi}
          rows={data.uses}
          rememberAs="ai.setup.tools.uses"
          wrapperStyle={{ maxHeight: '320px' }}
          defaultSort={{ column: 'when', direction: 'desc' }}
          columns={{ when: { value: u => u.at, type: 'date' }, by: u => u.by, tool: u => nameOf(u.tool), target: u => u.target, result: u => (u.ok ? 'worked' : 'failed'), answer: u => u.answer }}
          head={[{ key: 'when', label: 'When' }, { key: 'by', label: 'Person' }, { key: 'tool', label: 'Tool' }, { key: 'target', label: 'On' }, { key: 'result', label: 'Result' }, { key: 'answer', label: 'Answer' }]}
          rowKey={u => u.id}
          renderRow={u => (
                <tr>
                  <td>{formatDateTime(u.at)}</td><td>{u.by}</td><td>{nameOf(u.tool)}</td>
                  <td style={{ fontFamily: 'monospace', fontSize: '12px' }}>{u.target || '-'}</td>
                  <td><span className={S.chipClass(u.ok ? S.GREEN : S.RED)}>{u.ok ? 'worked' : 'failed'}</span></td>
                  <td style={{ fontFamily: 'monospace' }}>{u.answer}</td>
                </tr>
          )}
        />
      ) : <div className="mff-empty">No tool has been used yet.</div>)}
      <div className="mff-box-title" style={{ cursor: 'pointer' }} onClick={() => setLogOpen(o => !o)}>{logOpen ? '▾' : '▸'} History of changes</div>
      {logOpen && (data.log.length
        ? data.log.map(l => <div key={l.id} className="mff-meta">{formatDateTime(l.at)}: {l.by}, {l.action}, {nameOf(l.tool)}</div>)
        : <div className="mff-empty">No changes yet.</div>)}
    </div>
  );
}

export default ToolsPanel;
