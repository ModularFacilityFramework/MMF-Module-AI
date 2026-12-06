// Setup -> Skills: written instructions the AI loads for particular tasks,
// built like Claude Code skills (SKILL.md + optional reference files).
// Persisted per user: filter (ai.setup.skills.filter), the open sections
// (ai.setup.skills.sections), the unsaved draft (ai.setup.skills.draft) and
// the file open in it (ai.setup.skills.editorFile).
import React, { useCallback, useEffect, useState } from 'react';
import Overview from './Overview';
import SortedTable from './SortedTable';
import * as S from './styles';
import { formatDateTime } from './dates';
import useHold from './holdReload';
import useHelp from './help';

const text = err => err.response?.data?.error || 'That did not work. Try again.';
const SHOW = [['all', 'All'], ['on', 'On'], ['off', 'Off']];
const FILTER = { search: '', tag: '', show: 'all' };
const validFilter = v => Boolean(v) && typeof v.search === 'string' && typeof v.tag === 'string' && SHOW.some(s => s[0] === v.show);
const SECTIONS = { uses: false, changes: false };
const validSections = v => Boolean(v) && typeof v.uses === 'boolean' && typeof v.changes === 'boolean';
// A draft: { id (0 = new), content, tag, enabled, files: [{ name, content } | { name, from }] }.
// "from" names an unchanged file of the saved skill, so its text is not kept twice.
const validDraft = v => v === null || (Boolean(v) && Number.isInteger(v.id) && typeof v.content === 'string'
  && typeof v.tag === 'string' && typeof v.enabled === 'boolean' && Array.isArray(v.files)
  && v.files.every(f => f && typeof f.name === 'string' && (typeof f.content === 'string' || typeof f.from === 'string')));
// The two AI levels; earlier stored values are read as one of them.
const AUDIENCE = { standard: 'standard (everyone)', advanced: 'advanced (developers and administrators)' };
const levelOf = a => (['staff', 'developer', 'developer-admin', 'advanced'].includes(a) ? 'advanced' : 'standard');
const PAGE_STATE_MAX = 60000; // core keeps at most 64 KB per value
const mono = { fontFamily: 'SFMono-Regular, Consolas, monospace', fontSize: '12px' };
const when = at => formatDateTime(at);

// One frontmatter field, as the server reads it (skills.js parse): "examples" is a list of "- " lines.
function frontField(content, key) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content || '');
  if (!m) return key === 'examples' ? [] : '';
  const lines = m[1].split(/\r?\n/);
  const at = lines.findIndex(l => new RegExp(`^${key}:`, 'i').test(l));
  if (key === 'examples') {
    if (at < 0) return [];
    const out = [];
    for (let i = at + 1; i < lines.length && /^\s*-\s+/.test(lines[i]); i++) out.push(lines[i].replace(/^\s*-\s+/, ''));
    return out;
  }
  return at < 0 ? '' : lines[at].replace(new RegExp(`^${key}:\\s*`, 'i'), '');
}
// Writes one frontmatter field (removing it when empty), keeping the rest of the text as it is.
function setFrontField(content, key, value) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content || '');
  if (!m) return content;
  const lines = m[1].split(/\r?\n/);
  let at = lines.findIndex(l => new RegExp(`^${key}:`, 'i').test(l));
  let end = at + 1;
  if (at >= 0) while (end < lines.length && (key === 'examples' ? /^\s*-\s+/.test(lines[end]) : /^\s+\S/.test(lines[end]))) end += 1;
  const block = key === 'examples'
    ? (value.length ? [`${key}:`, ...value.map(v => `  - ${v}`)] : [])
    : (String(value).trim() ? [`${key}: ${String(value).replace(/\s*\n\s*/g, ' ')}`] : []);
  if (at < 0) { at = lines.length; end = at; }
  lines.splice(at, end - at, ...block);
  return `---\n${lines.join('\n')}\n---${content.slice(m[0].length)}`;
}

// One example request per line; empty lines are allowed while typing and left out of the skill.
function ExamplesField({ list, readOnly, onChange }) {
  const [text, setText] = useState(list.join('\n'));
  const clean = t => t.split('\n').map(x => x.trim()).filter(Boolean);
  useEffect(() => { if (clean(text).join('\n') !== list.join('\n')) setText(list.join('\n')); }, [list.join('\n')]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <textarea id="ai-skill-examples" style={{ ...S.field, width: '100%', boxSizing: 'border-box' }} rows={4} disabled={readOnly} placeholder="One per line, as people would ask"
      value={text} onChange={(e) => { setText(e.target.value); onChange(clean(e.target.value)); }} />
  );
}

// The skill name and description, read from the frontmatter as the server does.
function frontmatter(content) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content || '');
  const get = k => (m && (new RegExp(`^${k}:\\s*(.*)$`, 'mi').exec(m[1]) || [])[1]) || '';
  return { name: get('name').trim().replace(/^["']|["']$/g, ''), description: get('description').trim() };
}

// The saved versions of a skill: who saved which version when; show one, or
// restore it (saved again as the newest version). Table: ai.setup.skills.versions.
// Skill groups that are always on (no button in the chat, a small "General ✓" chip instead).
function AlwaysOnGroups({ api, data, reload, usePageState }) {
  const saved = (data.alwaysOn || []).join(', ');
  const [value, setValue] = usePageState('ai.setup.skills.alwaysOnDraft', null, v => v === null || typeof v === 'string');
  const [error, setError] = useState('');
  const shownValue = value !== null ? value : saved;
  const save = async () => {
    try { await api.put('/ai/setup/skill-groups', { alwaysOn: shownValue.split(',').map(g => g.trim()).filter(Boolean) }); setValue(null); setError(''); reload(); }
    catch (e) { setError(text(e)); }
  };
  return (
    <div style={{ ...S.small, marginBottom: '10px' }} data-testid="always-on-groups">
      <b>Groups always on</b> (their skills are offered in every chat, with no button; the chat shows a small chip):{' '}
      <input type="text" style={S.field} aria-label="Groups always on" value={shownValue} readOnly={!data.canEdit} onChange={e => setValue(e.target.value)} placeholder="none" />{' '}
      {data.canEdit && <button type="button" style={S.button(S.GREEN)} disabled={value === null || value === saved} onClick={save}>Save</button>}
      {' '}Other groups (cryoEM, MX, ...) get a "Use ... skills" button.
      {error && <div style={S.errorBanner}>{error}</div>}
    </div>
  );
}

function History({ coreApi, id, readOnly, reload, onRestored }) {
  const { api, usePageState } = coreApi;
  const [open, setOpen] = usePageState('ai.setup.skills.historyOpen', false, [true, false]);
  const [list, setList] = useState(null);
  const [shown, setShown] = useState(null); // a version in full
  const [confirm, setConfirm] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(() => api.get(`/ai/setup/skills/${id}/versions`).then(r => setList(r.data.versions)).catch(e => setError(text(e))), [api, id]);
  useEffect(() => { if (open) load(); }, [open, load]);
  const show = v => api.get(`/ai/setup/skills/${id}/versions/${v}`).then(r => setShown(r.data.version)).catch(e => setError(text(e)));
  const restore = async (v) => {
    try {
      await api.post(`/ai/setup/skills/${id}/versions/${v}/restore`);
      setConfirm(null); setShown(null); setError('');
      await load(); reload(); onRestored();
    } catch (e) { setError(text(e)); }
  };
  return (
    <div style={{ marginTop: '12px' }} data-testid="skill-history">
      <div style={{ ...S.heading, cursor: 'pointer' }} onClick={() => setOpen(o => !o)}>{open ? '▾' : '▸'} History (saved versions{list ? `: ${list.length}` : ''})</div>
      {open && error && <div style={S.errorBanner}>{error}</div>}
      {open && !list && !error && <div style={S.loading}>Loading...</div>}
      {open && list && (list.length ? (
        <SortedTable
          coreApi={coreApi}
          rows={list}
          rememberAs="ai.setup.skills.versions"
          defaultSort={{ column: 'version', direction: 'desc' }}
          wrapperStyle={{ maxHeight: '240px' }}
          columns={{ version: { value: v => v.version, type: 'number' }, saved: { value: v => v.savedAt, type: 'date' }, by: v => v.savedBy, change: v => v.action, size: { value: v => v.chars, type: 'number' } }}
          head={[{ key: 'version', label: 'Version' }, { key: 'saved', label: 'Saved' }, { key: 'by', label: 'By' }, { key: 'change', label: 'Change' }, { key: 'size', label: 'Characters' }, { key: 'actions', label: '' }]}
          rowKey={v => v.version}
          renderRow={(v, i) => (
            <tr>
              <td style={S.td}>{v.version}{list[0] && v.version === Math.max(...list.map(x => x.version)) ? ' (current)' : ''}</td>
              <td style={S.td}>{when(v.savedAt)}</td><td style={S.td}>{v.savedBy}</td><td style={S.td}>{v.action}</td><td style={S.td}>{v.chars}</td>
              <td style={S.td}>
                <button type="button" style={S.button(shown && shown.version === v.version ? S.BLUE : S.GREY)} onClick={() => (shown && shown.version === v.version ? setShown(null) : show(v.version))}>Show</button>{' '}
                {!readOnly && v.version !== Math.max(...list.map(x => x.version)) && (confirm === v.version
                  ? <><button type="button" style={S.button(S.GREEN)} onClick={() => restore(v.version)}>Yes, restore {v.version}</button> <button type="button" style={S.button(S.GREY)} onClick={() => setConfirm(null)}>No</button></>
                  : <button type="button" style={S.button(S.BLUE)} onClick={() => setConfirm(v.version)}>Restore</button>)}
              </td>
            </tr>
          )}
        />
      ) : <div style={S.empty}>No saved versions yet: the first is kept when the skill is next saved.</div>)}
      {open && shown && (
        <div style={{ marginTop: '8px' }} data-testid="skill-version">
          <div style={S.small}>Version {shown.version}, saved {when(shown.savedAt)} ({shown.action}){shown.files.length ? `, with ${shown.files.map(f => f.name).join(', ')}` : ''}. Read-only.</div>
          <pre style={{ ...S.pre, ...mono, whiteSpace: 'pre-wrap', maxHeight: '320px' }}>{shown.content}</pre>
        </div>
      )}
    </div>
  );
}

function Editor({ coreApi, api, data, draft, setDraft, resetDraft, tooBig, readOnly, reload, usePageState }) {
  const [openFile, setOpenFile] = usePageState('ai.setup.skills.editorFile', 'SKILL.md', v => typeof v === 'string');
  const [saved, setSaved] = useState(null); // the saved skill, for unchanged file texts
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    if (!draft.id) { setSaved(null); return undefined; }
    api.get(`/ai/setup/skills/${draft.id}`).then((r) => { if (alive) setSaved(r.data.skill); }).catch((err) => {
      if (!alive) return;
      if (err.response?.status === 404) {
        // Deleted meanwhile: keep what was typed, as a new skill.
        setDraft(d => (d ? { ...d, id: 0, files: d.files.filter(f => typeof f.content === 'string') } : d));
        setError('This skill was deleted meanwhile. Saving creates it again.');
      } else setError(text(err));
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, draft.id]);

  const fileText = f => (typeof f.content === 'string' ? f.content : ((saved && saved.files.find(x => x.name === f.from)) || {}).content);
  const current = openFile === 'SKILL.md' ? null : draft.files.find(f => f.name === openFile);
  const shown = current || openFile === 'SKILL.md' ? openFile : 'SKILL.md';
  const value = shown === 'SKILL.md' ? draft.content : fileText(current);
  const loading = shown !== 'SKILL.md' && value === undefined;
  const front = frontmatter(draft.content);

  const change = (v) => {
    if (shown === 'SKILL.md') setDraft(d => ({ ...d, content: v }));
    else setDraft(d => ({ ...d, files: d.files.map(f => (f.name === shown ? { name: f.name, content: v } : f)) }));
  };
  const rename = (name) => {
    if (draft.files.some(f => f.name === name)) return;
    setDraft(d => ({ ...d, files: d.files.map(f => (f.name === shown ? { ...f, name } : f)) }));
    setOpenFile(name);
  };
  const addFile = () => {
    const taken = new Set(draft.files.map(f => f.name));
    let n = 1;
    while (taken.has(`reference-${n}.md`)) n += 1;
    setDraft(d => ({ ...d, files: [...d.files, { name: `reference-${n}.md`, content: '' }] }));
    setOpenFile(`reference-${n}.md`);
  };
  const removeFile = () => {
    setDraft(d => ({ ...d, files: d.files.filter(f => f.name !== shown) }));
    setOpenFile('SKILL.md');
  };

  const save = async () => {
    const files = draft.files.map(f => ({ name: f.name, content: fileText(f) }));
    if (files.some(f => f.content === undefined)) { setError('The saved files are still loading. Try again in a moment.'); return; }
    setBusy(true);
    try {
      const body = { content: draft.content, tag: draft.tag, audience: levelOf(draft.audience), enabled: draft.enabled, files };
      if (draft.id) await api.put(`/ai/setup/skills/${draft.id}`, body);
      else await api.post('/ai/setup/skills', body);
      setError('');
      resetDraft();
      setOpenFile('SKILL.md');
      reload();
    } catch (err) {
      setError(text(err));
    } finally {
      setBusy(false);
    }
  };

  const tags = [...new Set(data.skills.map(s => s.tag).filter(Boolean))].sort();
  const limit = shown === 'SKILL.md' ? data.max.skillChars : data.max.fileChars;
  return (
    <div style={{ ...S.panel, padding: '14px', marginBottom: '15px' }} data-testid="skill-editor">
      <div style={{ fontSize: '14px', fontWeight: 600, marginBottom: '8px' }}>
        {readOnly ? 'Skill' : draft.id ? 'Edit skill' : 'New skill'}: {front.name || '(no name yet)'}
      </div>
      <div style={{ marginBottom: '8px', fontSize: '13px' }}>
        <label>
          Module tag{' '}
          <input style={{ ...S.field, width: '140px' }} list="ai-skill-tags" aria-label="Module tag" placeholder="for example slurm" maxLength={32} disabled={readOnly} value={draft.tag} onChange={e => setDraft(d => ({ ...d, tag: e.target.value }))} />
        </label>
        <datalist id="ai-skill-tags">{tags.map(t => <option key={t} value={t} />)}</datalist>
        <label style={{ marginLeft: '14px' }}>
          Level{' '}
          <select style={S.field} aria-label="Audience" disabled={readOnly} value={levelOf(draft.audience)} onChange={e => setDraft(d => ({ ...d, audience: e.target.value }))}>
            {Object.entries(AUDIENCE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </label>
        <label style={{ marginLeft: '14px' }}>
          <input type="checkbox" disabled={readOnly} checked={draft.enabled} onChange={e => setDraft(d => ({ ...d, enabled: e.target.checked }))} /> On (the AI may use it)
        </label>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '130px minmax(200px, 1fr)', gap: '6px', alignItems: 'start', fontSize: '13px', marginBottom: '10px' }} data-testid="skill-fields">
        <label htmlFor="ai-skill-groups">Groups</label>
        <span>
          <input id="ai-skill-groups" style={{ ...S.field, width: '100%', boxSizing: 'border-box' }} disabled={readOnly} placeholder="for example cryoEM, MX (comma between groups)"
            value={frontField(draft.content, 'groups')} onChange={e => setDraft(d => ({ ...d, content: setFrontField(d.content, 'groups', e.target.value) }))} />
          <span style={S.small}>The chat shows one "Use &lt;group&gt; skills" button per group; with it on, the AI picks among that group's skills.</span>
        </span>
        <label htmlFor="ai-skill-command">Command</label>
        <span>
          /<input id="ai-skill-command" style={{ ...S.field, ...mono, width: '160px' }} disabled={readOnly} placeholder="for example cryosparc"
            value={frontField(draft.content, 'command')} onChange={e => setDraft(d => ({ ...d, content: setFrontField(d.content, 'command', e.target.value.replace(/^\//, '').toLowerCase()) }))} />
          <span style={S.small}> typed in the chat, e.g. "/cryosparc Demo_ABC_010126", starts this skill with its Defaults.</span>
        </span>
        <label htmlFor="ai-skill-when">When to use</label>
        <textarea id="ai-skill-when" style={{ ...S.field, width: '100%', boxSizing: 'border-box' }} rows={2} disabled={readOnly} placeholder="In plain words: what the person wants when this skill is the right one"
          value={frontField(draft.content, 'when')} onChange={e => setDraft(d => ({ ...d, content: setFrontField(d.content, 'when', e.target.value) }))} />
        <label htmlFor="ai-skill-examples">Example requests</label>
        <span>
          <ExamplesField list={frontField(draft.content, 'examples')} readOnly={readOnly}
            onChange={l => setDraft(d => ({ ...d, content: setFrontField(d.content, 'examples', l) }))} />
          <span style={S.small}>The AI sees these, with "When to use", to choose the right skill. Defaults go in the steps below, under "## Defaults".</span>
        </span>
      </div>
      <div style={{ ...S.subTabBar, marginBottom: '0' }}>
        {['SKILL.md', ...draft.files.map(f => f.name)].map(n => (
          <div key={n} style={{ ...S.subTab(n === shown), padding: '6px 12px', ...mono }} onClick={() => setOpenFile(n)}>{n}</div>
        ))}
        {!readOnly && draft.files.length < data.max.files && (
          <div style={{ ...S.subTab(false), padding: '6px 12px' }} onClick={addFile}>+ Reference file</div>
        )}
      </div>
      {shown !== 'SKILL.md' && !readOnly && (
        <div style={{ margin: '8px 0', fontSize: '13px' }}>
          File name <input style={{ ...S.field, ...mono, width: '220px' }} aria-label="File name" maxLength={100} value={shown} onChange={e => rename(e.target.value)} />{' '}
          <button type="button" style={S.button(S.RED)} onClick={removeFile}>Remove this file</button>
        </div>
      )}
      <textarea
        style={{ ...S.field, ...mono, width: '100%', boxSizing: 'border-box', marginTop: '8px' }}
        rows={18}
        aria-label={shown}
        readOnly={readOnly || loading}
        value={loading ? 'Loading...' : value || ''}
        onChange={e => change(e.target.value)}
      />
      <div style={S.small}>
        {(value || '').length} of at most {limit} characters.
        {shown === 'SKILL.md' && ' Start with the frontmatter (name: lowercase-with-hyphens, description: what it does and exactly when to use it), then short numbered steps. Put long tables or details in reference files and say in the steps when to read them.'}
      </div>
      {tooBig && <div style={{ ...S.warningBanner, marginTop: '8px' }}>This draft is too large to be kept if you leave the page: save it first.</div>}
      {error && <div style={S.errorBanner}>{error}</div>}
      <div style={{ marginTop: '10px' }}>
        {!readOnly && <button type="button" style={S.button(S.BLUE, busy)} disabled={busy} onClick={save}>Save</button>}
        <button type="button" style={S.button(S.GREY)} onClick={() => { resetDraft(); setOpenFile('SKILL.md'); }}>{readOnly ? 'Close' : 'Cancel'}</button>
      </div>
      {draft.id > 0 && <History coreApi={coreApi} id={draft.id} readOnly={readOnly} reload={reload} onRestored={() => { resetDraft(); setOpenFile('SKILL.md'); }} />}
    </div>
  );
}

function SkillsPanel({ coreApi }) {
  const { api, usePageState } = coreApi;
  const { HelpTip } = useHelp(coreApi);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = usePageState('ai.setup.skills.filter', FILTER, validFilter);
  const [sections, setSections] = usePageState('ai.setup.skills.sections', SECTIONS, validSections);
  const [savedDraft, setSavedDraft, resetSavedDraft] = usePageState('ai.setup.skills.draft', null, validDraft);
  const [bigDraft, setBigDraft] = useState(null); // too large for page state: kept here only
  const [deleting, setDeleting] = useState(null);

  const draft = bigDraft || savedDraft;
  useHold(coreApi, Boolean(bigDraft), 'An unsaved skill is too large to keep over a reload: save it first.');
  const setDraft = (next) => {
    const v = typeof next === 'function' ? next(draft) : next;
    if (v && JSON.stringify(v).length > PAGE_STATE_MAX) setBigDraft(v);
    else { setBigDraft(null); setSavedDraft(v); }
  };
  const resetDraft = () => { setBigDraft(null); resetSavedDraft(); };

  const load = useCallback(() => api.get('/ai/setup/skills').then((r) => { setData(r.data); setError(''); }).catch(e => setError(text(e))), [api]);
  useEffect(() => { load(); }, [load]);

  const act = async (fn) => {
    try { await fn(); setError(''); } catch (err) { setError(text(err)); }
    load();
  };

  if (!data) return error ? <div style={S.errorBanner}>{error}</div> : <div style={S.loading}>Loading...</div>;
  const tags = [...new Set(data.skills.map(s => s.tag).filter(Boolean))].sort();
  const tag = tags.includes(filter.tag) ? filter.tag : ''; // a tag nobody uses any more: show all
  const q = filter.search.trim().toLowerCase();
  const shown = data.skills.filter(s => (!q || `${s.name} ${s.description}`.toLowerCase().includes(q))
    && (!tag || s.tag === tag) && (filter.show === 'all' || (filter.show === 'on') === s.enabled));
  const onCount = data.skills.filter(s => s.enabled).length;
  // Skills that are on but name tools that are not installed or are switched off on Setup -> Tools.
  const lacking = data.skills.filter(s => s.enabled && (s.toolsMissing || []).length);
  const open = s => setDraft({ id: s.id, content: '', tag: '', enabled: s.enabled, files: [], loading: true });

  return (
    <div>
      <div style={S.infoPanel}>
        <strong>What is a skill?</strong> A skill is a short set of written instructions for one kind of task, for example how this
        facility wants a buffer recipe or a booking request written. The AI always sees the name and description of every skill
        that is on. When a question matches a description, the AI loads that skill's steps (and, if the steps say so, its reference
        files) and follows them. The chat shows when a skill is loaded. Skills are written like Claude Code skills: a SKILL.md with a
        frontmatter, then the steps.
      </div>
      <Overview title="Skills" items={data.overview} coreApi={coreApi} stateKey="ai.setup.skills.overviewOpen" />
      {!data.loadedCanUse && (
        <div style={S.warningBanner}>
          {data.loadedModel ? `The loaded model (${data.loadedModel}) cannot use skills: it answers without them.` : 'No model is loaded.'} Skills work with: {data.capableModels.join(', ') || 'none'}.
        </div>
      )}
      {onCount > data.max.listed && (
        <div style={S.warningBanner}>{onCount} skills are on; the AI is shown only the first {data.max.listed} (by name).</div>
      )}
      {lacking.length > 0 && (
        <div style={S.warningBanner} data-testid="skills-tools-missing">
          <HelpTip tab="setup" tipKey="skill_tools_missing" anchor="skills">
            {lacking.length === 1 ? 'A skill that is on needs' : `${lacking.length} skills that are on need`} tools that are not installed or are switched off,
            so the AI cannot use them and tells people so:
          </HelpTip>
          {lacking.map(s => <div key={s.id}><b>{s.name}</b>: {s.toolsMissing.map(t => `${t.tool} (${t.why})`).join(', ')}</div>)}
          Install and switch them on in Setup → Tools.
        </div>
      )}
      {error && <div style={S.errorBanner}>{error}</div>}
      <AlwaysOnGroups api={api} data={data} reload={load} usePageState={usePageState} />
      {data.canEdit && Array.isArray(data.ready) && data.ready.some(r => !r.added || r.newer) && (
        <div style={{ ...S.successBanner, marginBottom: '10px' }} data-testid="ready-skills">
          <b>Ready-made skills</b> that come with the module:
          {data.ready.filter(r => !r.added || r.newer).map(r => (
            <div key={r.name} style={{ marginTop: '4px' }}>
              {r.added
                ? <button type="button" style={S.button(S.GREEN)} title="Replace this skill's text with the module's version; the current text stays in its History"
                  onClick={() => { if (window.confirm(`Replace the text of ${r.name} with the version that comes with the module? The current text stays in its History and can be restored.`)) act(() => api.post(`/ai/setup/skills/ready/${r.name}`)); }}>Update</button>
                : <button type="button" style={S.button(S.GREEN)} onClick={() => act(() => api.post(`/ai/setup/skills/ready/${r.name}`))}>Add</button>}{' '}
              <b>{r.name}</b>{r.added && <span style={S.small}> (its text differs from the module's version)</span>}: <span style={S.small}>{r.description}</span>
            </div>
          ))}
        </div>
      )}
      {draft && <EditorLoader coreApi={coreApi} api={api} data={data} draft={draft} setDraft={setDraft} resetDraft={resetDraft} tooBig={Boolean(bigDraft)} readOnly={!data.canEdit} reload={load} usePageState={usePageState} />}
      <div style={{ marginBottom: '12px' }}>
        <input type="search" style={S.field} placeholder="Search skills" aria-label="Search skills" value={filter.search} onChange={e => setFilter(f => ({ ...f, search: e.target.value }))} />{' '}
        <select style={S.field} aria-label="Module tag filter" value={tag} onChange={e => setFilter(f => ({ ...f, tag: e.target.value }))}>
          <option value="">All tags</option>
          {tags.map(t => <option key={t} value={t}>{t}</option>)}
        </select>{' '}
        <select style={S.field} aria-label="Show" value={filter.show} onChange={e => setFilter(f => ({ ...f, show: e.target.value }))}>
          {SHOW.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>{' '}
        {data.canEdit && !draft && (
          <button type="button" style={S.button(S.GREEN)} onClick={() => setDraft({ id: 0, content: data.template, tag: '', enabled: true, files: [] })}>New skill</button>
        )}
      </div>
      {shown.length ? (
        <SortedTable
          coreApi={coreApi}
          rows={shown}
          rememberAs="ai.setup.skills.list"
          columns={{
            name: s => s.name, description: s => s.description, tag: s => s.tag, audience: s => levelOf(s.audience),
            files: { value: s => s.files.length, type: 'number' }, state: s => (s.enabled ? 'on' : 'off')
          }}
          head={[
            { key: 'name', label: 'Skill' }, { key: 'description', label: 'When the AI uses it' }, { key: 'tag', label: 'Tag' }, { key: 'audience', label: 'Level' },
            { key: 'files', label: 'Files' }, { key: 'state', label: 'State' }, { key: 'actions', label: '' }
          ]}
          rowKey={s => s.id}
          renderRow={s => (
                <tr data-testid={`skill-${s.name}`}>
                  <td style={{ ...S.td, ...mono }}>{s.name}{(s.command || (s.groups || []).length > 0) && <div style={{ ...S.small, fontFamily: 'inherit' }}>{[s.command && `/${s.command}`, (s.groups || []).length && `groups: ${s.groups.join(', ')}`].filter(Boolean).join(' · ')}</div>}</td>
                  <td style={S.td}>{s.description}</td>
                  <td style={S.td}>{s.tag || '-'}</td>
                  <td style={S.td}>{AUDIENCE[levelOf(s.audience)]}</td>
                  <td style={S.td}>{s.files.length || '-'}</td>
                  <td style={S.td}>
                    <span style={S.chip(s.enabled ? S.GREEN : S.GREY)}>{s.enabled ? 'on' : 'off'}</span>
                    {(s.toolsMissing || []).length > 0 && (
                      <div style={{ ...S.small, color: S.C.warn }} title={s.toolsMissing.map(t => `${t.tool}: ${t.why}`).join('\n')}>
                        <HelpTip tab="setup" tipKey="skill_tools_missing" anchor="skills">{s.toolsMissing.length} tool{s.toolsMissing.length === 1 ? '' : 's'} missing</HelpTip>
                      </div>
                    )}
                  </td>
                  <td style={{ ...S.td, whiteSpace: 'nowrap' }}>
                    {!draft && <button type="button" style={S.button(S.GREY)} onClick={() => open(s)}>{data.canEdit ? 'Edit' : 'View'}</button>}
                    {data.canEdit && (
                      <button type="button" style={S.button(s.enabled ? S.GREY : S.BLUE)} onClick={() => act(() => api.post(`/ai/setup/skills/${s.id}/enabled`, { enabled: !s.enabled }))}>
                        {s.enabled ? 'Switch off' : 'Switch on'}
                      </button>
                    )}
                    {data.canEdit && deleting !== s.id && <button type="button" style={S.button(S.RED)} onClick={() => setDeleting(s.id)}>Delete…</button>}
                    {data.canEdit && deleting === s.id && (
                      <>
                        <span style={S.small}>Delete {s.name} and its files? </span>
                        <button type="button" style={S.button(S.RED)} onClick={() => { setDeleting(null); act(() => api.delete(`/ai/setup/skills/${s.id}`)); }}>Delete</button>
                        <button type="button" style={S.button(S.GREY)} onClick={() => setDeleting(null)}>Keep</button>
                      </>
                    )}
                  </td>
                </tr>
          )}
        />
      ) : <div style={S.empty}>{data.skills.length ? 'No skill matches.' : 'No skills yet.'}</div>}

      <div style={{ ...S.heading, cursor: 'pointer' }} onClick={() => setSections(s => ({ ...s, uses: !s.uses }))}>{sections.uses ? '▾' : '▸'} Skills loaded in answers</div>
      {sections.uses && (data.uses.length ? (
        <SortedTable
          coreApi={coreApi}
          rows={data.uses}
          rememberAs="ai.setup.skills.uses"
          defaultSort={{ column: 'when', direction: 'desc' }}
          columns={{ when: { value: u => u.at, type: 'date' }, by: u => u.by, skill: u => u.skill, file: u => u.file || 'SKILL.md', model: u => u.model, answer: u => u.answer }}
          head={[{ key: 'when', label: 'When' }, { key: 'by', label: 'Person' }, { key: 'skill', label: 'Skill' }, { key: 'file', label: 'File' }, { key: 'model', label: 'Model' }, { key: 'answer', label: 'Answer' }]}
          rowKey={u => u.id}
          renderRow={u => (
                <tr>
                  <td style={S.td}>{when(u.at)}</td><td style={S.td}>{u.by}</td><td style={{ ...S.td, ...mono }}>{u.skill}</td>
                  <td style={{ ...S.td, ...mono }}>{u.file || 'SKILL.md'}</td><td style={S.td}>{u.model}</td><td style={{ ...S.td, ...mono }}>{u.answer}</td>
                </tr>
          )}
        />
      ) : <div style={S.empty}>No skill has been loaded yet.</div>)}
      <div style={{ ...S.heading, cursor: 'pointer' }} onClick={() => setSections(s => ({ ...s, changes: !s.changes }))}>{sections.changes ? '▾' : '▸'} History of changes</div>
      {sections.changes && (data.changes.length
        ? data.changes.map(c => <div key={c.id} style={S.small}>{when(c.at)}: {c.by}, {c.action}, {c.skill}</div>)
        : <div style={S.empty}>No changes yet.</div>)}
    </div>
  );
}

// Opening a saved skill: fetch it, then fill the draft from it.
function EditorLoader(props) {
  const { api, draft, setDraft, resetDraft } = props;
  const [error, setError] = useState('');
  useEffect(() => {
    if (!draft.loading) return undefined;
    let alive = true;
    api.get(`/ai/setup/skills/${draft.id}`).then((r) => {
      const s = r.data.skill;
      if (alive) setDraft({ id: s.id, content: s.content, tag: s.tag || '', audience: levelOf(s.audience), enabled: s.enabled, files: s.files.map(f => ({ name: f.name, from: f.name })) });
    }).catch((err) => {
      if (!alive) return;
      if (err.response?.status === 404) resetDraft(); // deleted meanwhile: nothing to show
      else setError(text(err));
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.loading, draft.id]);
  if (draft.loading) return error ? <div style={S.errorBanner}>{error}</div> : <div style={S.loading}>Loading...</div>;
  return <Editor {...props} />;
}

export default SkillsPanel;
