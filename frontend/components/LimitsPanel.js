// Setup -> Limits: every quota and limit, with its default. Unsaved edits
// persist (ai.setup.limits.draft).
import React, { useCallback, useEffect, useState } from 'react';
import SortedTable from './SortedTable';
import * as S from './styles';

const text = err => err.response?.data?.error || 'That did not work. Try again.';
const isDraft = v => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function LimitsPanel({ coreApi }) {
  const { api, usePageState } = coreApi;
  const [data, setData] = useState(null);
  const [draft, setDraft, resetDraft] = usePageState('ai.setup.limits.draft', {}, isDraft); // key -> text, or null = default
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  const load = useCallback(() => api.get('/ai/setup/limits').then(r => setData(r.data)).catch(e => setError(text(e))), [api]);
  useEffect(() => { load(); }, [load]);

  if (!data) return error ? <div className="mff-error">{error}</div> : <div className="mff-loading">Loading...</div>;

  const shown = key => (key in draft ? (draft[key] === null ? data.defaults[key] : draft[key]) : data.values[key]);
  const invalid = (s) => {
    const v = Number(shown(s.key));
    return !Number.isInteger(v) || v < s.min || v > s.max || shown(s.key) === '';
  };
  const bad = data.specs.filter(invalid);
  const edited = data.specs.some(s => s.key in draft);
  const set = (key, value) => { setSaved(false); setDraft(d => ({ ...d, [key]: value })); };

  const save = async () => {
    const body = {};
    for (const s of data.specs) if (s.key in draft) body[s.key] = draft[s.key] === null ? null : Number(draft[s.key]);
    try {
      await api.put('/ai/setup/limits', body);
      resetDraft();
      await load();
      setError('');
      setSaved(true);
    } catch (err) { setError(text(err)); }
  };

  return (
    <div>
      <p className="mff-muted">
        Changes apply within a few seconds, without a restart. Answers already running keep the limits they started with.
        {!data.canEdit && ' Only administrators and developers can change them.'}
      </p>
      <SortedTable
        coreApi={coreApi}
        rows={data.specs}
        rememberAs="ai.setup.limits.table"
        columns={{
          label: s => s.label,
          value: { value: s => data.values[s.key], type: 'number' }, // the saved value: rows do not move while typing
          allowed: { value: s => s.min, type: 'number' },
          default: { value: s => data.defaults[s.key], type: 'number' }
        }}
        head={[{ key: 'label', label: 'Limit' }, { key: 'value', label: 'Value' }, { key: 'allowed', label: 'Allowed' }, { key: 'default', label: 'Default' }, { key: 'actions', label: '' }]}
        rowKey={s => s.key}
        renderRow={s => (
              <tr>
                <td>{s.label}{s.help && <div className="mff-meta">{s.help}</div>}</td>
                <td>
                  <input
                    type="number"
                    aria-label={s.label}
                    className="mff-input" style={{ width: '100px', borderColor: invalid(s) ? S.RED : S.C.line, backgroundColor: s.key in draft ? S.tint(S.C.warn, 25) : S.C.surface }}
                    disabled={!data.canEdit}
                    min={s.min}
                    max={s.max}
                    value={shown(s.key)}
                    onChange={e => set(s.key, e.target.value)}
                  /> {s.unit}
                </td>
                <td className="mff-muted">{s.min.toLocaleString()} to {s.max.toLocaleString()}</td>
                <td className="mff-muted">{data.defaults[s.key].toLocaleString()}</td>
                <td>
                  {data.canEdit && Number(shown(s.key)) !== data.defaults[s.key] && (
                    <button type="button" className={S.btn(S.GREY)} onClick={() => set(s.key, null)}>Reset to default</button>
                  )}
                </td>
              </tr>
        )}
      />
      {error && <div className="mff-error">{error}</div>}
      {data.canEdit && (
        <div className="mff-toolbar" style={{ marginTop: '12px' }}>
          <button type="button" className={S.btn(S.BLUE)} disabled={!edited || bad.length > 0} onClick={save}>Save</button>
          {edited && <button type="button" className={S.btn(S.GREY)} onClick={() => resetDraft()}>Discard changes</button>}
          {bad.length > 0 && <span className="mff-meta" style={{ color: S.RED }}>Check: {bad.map(s => s.label).join(', ')}</span>}
          {saved && <span className="mff-meta">Saved.</span>}
        </div>
      )}
    </div>
  );
}

export default LimitsPanel;
