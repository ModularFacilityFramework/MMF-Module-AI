// Setup -> Configuration: shows whether the module's
// configuration in core's .env is complete. Values are never shown - only
// whether each MODULE_AI_* key is set - except the model list, which is
// display data. Later steps add the Model, Benchmark, Tools, Limits and
// Usage sub-tabs.
import React, { useCallback, useEffect, useState } from 'react';
import SortedTable from './SortedTable';
import * as S from './styles';

const CAPABILITY_TEXT = {
  vision: 'reads images',
  thinking: 'can think before answering (can be switched off)',
  'thinking-r1': 'always thinks before answering',
  tools: 'can use tools'
};

function ConfigPanel({ coreApi }) {
  const { api } = coreApi;
  const [status, setStatus] = useState(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  const refresh = useCallback(() => {
    setRefreshing(true);
    setError('');
    api.get('/ai/setup/status')
      .then(res => setStatus(res.data))
      .catch(err => setError(err.response?.data?.error || err.message))
      .finally(() => setRefreshing(false));
  }, [api]);
  useEffect(() => { refresh(); }, [refresh]);

  if (!status) return <div className="mff-loading">Loading...</div>;
  const { config } = status;

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', marginBottom: '10px' }}>
        <div className="mff-box-title" style={{ margin: 0, flex: 1 }}>Configuration</div>
        <button
          className={S.btn(S.GREY)}
          onClick={refresh}
          disabled={refreshing}
        >
          {refreshing ? 'Checking...' : 'Check again'}
        </button>
      </div>
      {error && <div className="mff-error">{error}</div>}
      {config.missing.length > 0 ? (
        <div className="mff-warning">
          Missing settings: {config.missing.join(', ')}. They go in core's <code>App_backend/.env</code>,
          followed by a restart of the MFF backend.
        </div>
      ) : (
        <p className="mff-muted">All required settings are present.</p>
      )}
      {config.modelErrors.length > 0 && (
        <div className="mff-warning">Problems in MODULE_AI_MODELS: {config.modelErrors.join('; ')}</div>
      )}

      <SortedTable
        coreApi={coreApi}
        rows={config.keys}
        rememberAs="ai.setup.config.settings"
        columns={{
          key: k => k.key,
          needed: k => (k.required ? 'required' : 'optional'),
          state: k => (k.set ? 'set' : k.required ? 'missing' : 'not set')
        }}
        head={[{ key: 'key', label: 'Setting' }, { key: 'needed', label: 'Needed' }, { key: 'state', label: 'State' }]}
        rowKey={k => k.key}
        renderRow={k => (
              <tr>
                <td><code>{k.key}</code></td>
                <td>{k.required ? 'required' : 'optional'}</td>
                <td>
                  {k.set
                    ? <span className={S.chipClass(S.GREEN)}>set</span>
                    : <span className={k.required ? S.chipClass(S.RED) : S.chipClass('warning')}>{k.required ? 'missing' : 'not set (default used)'}</span>}
                </td>
              </tr>
        )}
      />

      <div className="mff-box-title">Models</div>
      {config.models.length === 0 ? (
        <div className="mff-empty">No models configured.</div>
      ) : (
        <SortedTable
          coreApi={coreApi}
          rows={config.models}
          rememberAs="ai.setup.config.models"
          columns={{
            keyword: m => m.keyword,
            label: m => m.label,
            capabilities: m => (m.capabilities.length ? m.capabilities.map(c => CAPABILITY_TEXT[c] || c).join('; ') : 'text only')
          }}
          head={[{ key: 'keyword', label: 'Keyword' }, { key: 'label', label: 'Name' }, { key: 'capabilities', label: 'What it can do' }]}
          rowKey={m => m.keyword}
          renderRow={m => (
                <tr>
                  <td><code>{m.keyword}</code></td>
                  <td>{m.label}</td>
                  <td>
                    {m.capabilities.length
                      ? m.capabilities.map(c => CAPABILITY_TEXT[c] || c).join('; ')
                      : 'text only'}
                  </td>
                </tr>
          )}
        />
      )}
      <p className="mff-muted" style={{ marginTop: '15px', fontSize: '13px' }}>
        Chats and uploads will be kept in each user's server storage, in the folder <code>{config.storageSubdir}</code>.
        {config.apiKeyInUse ? ' The AI server key is in use.' : ' Set MODULE_AI_VLLM_API_KEY to the AI server key.'}
      </p>
    </div>
  );
}

export default ConfigPanel;
