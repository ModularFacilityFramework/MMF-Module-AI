// The module's top-level content (passed to registerDashboardTab in
// frontend/index.js). Core's Dashboard wrapper already applies the page
// padding (8 px), so this starts directly with the module's own sub-tab bar
// (docs/MFF-Core_module-ui-guide.md, "Sub-tab bar").
//
// Tabs: Chat (everyone with module access), Training data (the manifest page
// "training") and Setup (the manifest page "setup"); a page tab is shown only
// when the backend's requirePage lets this user through. The selected tab is
// remembered per user with usePageState.
import React, { useEffect, useState } from 'react';
import ChatTab from './ChatTab';
import SetupTab from './SetupTab';
import TrainingTab from './TrainingTab';
import * as S from './styles';
import layout from './layout.module.css';
import useHelp from './help';

// The help page of each sub-tab (docs/help/ai/<page>.md) and its anchor.
const HELP = { chat: ['ai', 'chat'], training: ['training', undefined], setup: ['setup', undefined] };

const TAB_KEYS = ['chat', 'training', 'setup'];

function Dashboard({ coreApi }) {
  const { api, usePageState } = coreApi;
  const [activeTab, setActiveTab] = usePageState('ai.main.tab', 'chat', TAB_KEYS);
  // null = still checking, true/false = may this user open Setup?
  const [canSetup, setCanSetup] = useState(null);
  const [setupStatus, setSetupStatus] = useState(null);
  const [canTraining, setCanTraining] = useState(null);
  const { HelpIcon } = useHelp(coreApi);

  useEffect(() => {
    let cancelled = false;
    api.get('/ai/setup/status')
      .then(res => {
        if (cancelled) return;
        setSetupStatus(res.data);
        setCanSetup(true);
      })
      .catch(() => { if (!cancelled) setCanSetup(false); });
    api.get('/ai/training/status')
      .then(() => { if (!cancelled) setCanTraining(true); })
      .catch(() => { if (!cancelled) setCanTraining(false); });
    return () => { cancelled = true; };
  }, [api]);

  const tabs = [{ key: 'chat', label: 'Chat' }];
  if (canTraining) tabs.push({ key: 'training', label: 'Training data' });
  if (canSetup) tabs.push({ key: 'setup', label: 'Setup' });

  // A saved tab this user can no longer see (Setup access removed) falls back
  // to Chat for display, without overwriting the saved choice.
  const shown = tabs.some(t => t.key === activeTab) ? activeTab : 'chat';
  if ((canSetup === null && activeTab === 'setup') || (canTraining === null && activeTab === 'training')) return <div style={S.loading}>Loading...</div>;

  return (
    <div className={layout.root}>
      <div style={S.subTabBar}>
        {tabs.map(tab => (
          <div key={tab.key} style={S.subTab(tab.key === shown)} onClick={() => setActiveTab(tab.key)}>
            {tab.label}
          </div>
        ))}
        <span style={{ marginLeft: 'auto', alignSelf: 'center', padding: '0 8px' }}>
          <HelpIcon page={HELP[shown][0]} anchor={HELP[shown][1]} label={tabs.find(t => t.key === shown).label} />
        </span>
      </div>
      <div style={S.contentPanel}>
        {shown === 'setup' && <SetupTab coreApi={coreApi} initialStatus={setupStatus} />}
        {shown === 'training' && <TrainingTab coreApi={coreApi} />}
        {shown === 'chat' && <ChatTab coreApi={coreApi} />}
      </div>
    </div>
  );
}

export default Dashboard;
