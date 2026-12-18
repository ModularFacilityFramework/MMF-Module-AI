// Setup tab (manifest page "setup"; core's page access decides who sees it).
// The selected sub-tab persists per user (ai.setup.subtab).
import React from 'react';
import ModelCard from './ModelCard';
import ConfigPanel from './ConfigPanel';
import BenchmarkPanel from './BenchmarkPanel';
import ToolsPanel from './ToolsPanel';
import ToolServersPanel from './ToolServersPanel';
import SkillsPanel from './SkillsPanel';
import IdentityPanel from './IdentityPanel';
import SafetyPanel from './SafetyPanel';
import LimitsPanel from './LimitsPanel';
import UsagePanel from './UsagePanel';
import TrainingBankPanel from './TrainingBankPanel';
import useHelp from './help';

const SUBTABS = [
  { key: 'model', label: 'Model' },
  { key: 'benchmark', label: 'Benchmark' },
  { key: 'tools', label: 'Tools' },
  { key: 'toolservers', label: 'Tool servers' },
  { key: 'identity', label: 'Identity' },
  { key: 'skills', label: 'Skills' },
  { key: 'safety', label: 'Safety' },
  { key: 'limits', label: 'Limits' },
  { key: 'usage', label: 'Usage' },
  { key: 'trainingbank', label: 'Training bank' },
  { key: 'config', label: 'Configuration' }
];

function SetupTab({ coreApi }) {
  const [subtab, setSubtab] = coreApi.usePageState('ai.setup.subtab', 'model', SUBTABS.map(t => t.key));
  const { HelpIcon } = useHelp(coreApi);

  return (
    <div>
      <div className="mff-tabs mff-subtabs" role="tablist" style={{ marginBottom: '15px' }}>
        {SUBTABS.map(t => (
          <button type="button" role="tab" aria-selected={t.key === subtab} key={t.key} className="mff-tab" onClick={() => setSubtab(t.key)}>{t.label}</button>
        ))}
        <span style={{ marginLeft: 'auto', alignSelf: 'center', padding: '0 8px' }}>
          <HelpIcon page="setup" anchor={subtab} label={SUBTABS.find(t => t.key === subtab).label} />
        </span>
      </div>
      {subtab === 'model' && <ModelCard coreApi={coreApi} />}
      {subtab === 'benchmark' && <BenchmarkPanel coreApi={coreApi} />}
      {subtab === 'tools' && <ToolsPanel coreApi={coreApi} />}
      {subtab === 'toolservers' && <ToolServersPanel coreApi={coreApi} />}
      {subtab === 'identity' && <IdentityPanel coreApi={coreApi} />}
      {subtab === 'skills' && <SkillsPanel coreApi={coreApi} />}
      {subtab === 'safety' && <SafetyPanel coreApi={coreApi} />}
      {subtab === 'limits' && <LimitsPanel coreApi={coreApi} />}
      {subtab === 'usage' && <UsagePanel coreApi={coreApi} />}
      {subtab === 'trainingbank' && <TrainingBankPanel coreApi={coreApi} />}
      {subtab === 'config' && <ConfigPanel coreApi={coreApi} />}
    </div>
  );
}

export default SetupTab;
