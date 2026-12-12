// Setup -> Training bank: the folder on disc of the training-data bank (lib/trainingBank.js). The
// typed folder is kept as a draft per user (ai.setup.trainingBank.draft) until it is saved.
import React, { useCallback, useEffect, useState } from 'react';
import * as S from './styles';

const size = n => (n >= 1e12 ? `${(n / 1e12).toFixed(1)} TB` : n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`);
const text = err => err.response?.data?.error || 'Something went wrong.';

function TrainingBankPanel({ coreApi }) {
  const { api, usePageState } = coreApi;
  const [status, setStatus] = useState(null);
  const [draft, setDraft] = usePageState('ai.setup.trainingBank.draft', '', v => typeof v === 'string');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const load = useCallback(() => api.get('/ai/setup/training-bank').then(r => setStatus(r.data)).catch(e => setError(text(e))), [api]);
  useEffect(() => { load(); }, [load]);
  const value = draft || (status ? status.root : '');
  const save = () => {
    setBusy(true);
    setSaved(false);
    api.put('/ai/setup/training-bank', { root: value.trim() })
      .then((r) => { setStatus(r.data); setDraft(''); setError(''); setSaved(true); })
      .catch(e => setError(text(e)))
      .finally(() => setBusy(false));
  };
  if (!status) return error ? <div style={S.errorBanner}>{error}</div> : <div style={S.loading}>Loading...</div>;
  return (
    <div>
      <p style={S.paragraph}>
        The folder where the training-data bank keeps its examples (one folder per example: the image, the marked image and its details) and its frozen dataset versions.
        The AI backend must be able to write there. Examples already written stay where they are when the folder is changed.
      </p>
      {error && <div style={S.errorBanner}>{error}</div>}
      {saved && <div style={S.successBanner}>Saved.</div>}
      <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
        <input style={{ ...S.field, flex: '1 1 320px' }} aria-label="Training bank folder" value={value} onChange={e => { setDraft(e.target.value); setSaved(false); }} />
        <button type="button" disabled={busy || !value.trim() || value.trim() === status.root} style={S.button(S.BLUE, busy || !value.trim() || value.trim() === status.root)} onClick={save}>Save</button>
        {value !== status.default && <button type="button" style={S.button(S.GREY)} onClick={() => setDraft(status.default)}>Use the default</button>}
      </div>
      <div style={{ ...S.small, marginTop: '8px' }}>
        Now: <code>{status.root}</code>{' '}
        {status.writable ? <span style={S.chip(S.GREEN)}>ready</span> : <span style={S.chip(S.RED)}>{status.exists ? 'not writable' : status.canCreate ? 'made when the first example arrives' : 'cannot be created'}</span>}
        {status.freeBytes !== null && status.freeBytes !== undefined && ` ${size(status.freeBytes)} free`}. Default: <code>{status.default}</code>.
      </div>
    </div>
  );
}

export default TrainingBankPanel;
