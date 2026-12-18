// The module's top-level content (passed to registerDashboardTab in
// frontend/index.js). Core's Dashboard wrapper already applies the page
// padding (8 px), so this starts directly with the module's own sub-tab bar
// (docs/MFF-Core_module-ui-guide.md, "Sub-tab bar").
//
// Tabs: Chat (everyone with module access), Training data (the manifest page
// "training": the training-data bank and Nucleo's records) and Setup (the manifest page "setup"). Which page tabs a user gets is
// core's page access only (Access page; coreApi.useModuleAccess); the backend
// enforces it with requirePage. The selected tab is remembered per user with usePageState.
import React from 'react';
import ChatTab from './ChatTab';
import SetupTab from './SetupTab';
import TrainingData from './TrainingData';
import layout from './layout.module.css';
import useHelp from './help';

// The help page of each sub-tab (docs/help/ai/<page>.md) and its anchor.
const HELP = { chat: ['ai', 'chat'], training: ['training', undefined], setup: ['setup', undefined] };

const TAB_KEYS = ['chat', 'training', 'setup'];

function Dashboard({ coreApi }) {
  const { usePageState } = coreApi;
  const [activeTab, setActiveTab] = usePageState('ai.main.tab', 'chat', TAB_KEYS);
  const access = coreApi.useModuleAccess('ai');
  const { HelpIcon } = useHelp(coreApi);
  const allowed = key => !access.loading && (access.pages === null || access.pages.includes(key));

  const tabs = [{ key: 'chat', label: 'Chat' }];
  if (allowed('training')) tabs.push({ key: 'training', label: 'Training data' });
  if (allowed('setup')) tabs.push({ key: 'setup', label: 'Setup' });

  // A saved tab this user can no longer see (Setup access removed) falls back
  // to Chat for display, without overwriting the saved choice.
  const shown = tabs.some(t => t.key === activeTab) ? activeTab : 'chat';
  if (access.loading && activeTab !== 'chat') return <div className="mff-loading">Loading...</div>;

  return (
    <div className={layout.root}>
      <div className="mff-tabs mff-subtabs" role="tablist">
        {tabs.map(tab => (
          <button type="button" role="tab" aria-selected={tab.key === shown} key={tab.key} className="mff-tab" onClick={() => setActiveTab(tab.key)}>
            {tab.label}
          </button>
        ))}
        <span style={{ marginLeft: 'auto', alignSelf: 'center', padding: '0 8px' }}>
          <HelpIcon page={HELP[shown][0]} anchor={HELP[shown][1]} label={tabs.find(t => t.key === shown).label} />
        </span>
      </div>
      <div style={{ paddingTop: '8px' }}>
        {shown === 'setup' && <SetupTab coreApi={coreApi} />}
        {shown === 'training' && <TrainingData coreApi={coreApi} />}
        {shown === 'chat' && <ChatTab coreApi={coreApi} />}
      </div>
    </div>
  );
}

export default Dashboard;
