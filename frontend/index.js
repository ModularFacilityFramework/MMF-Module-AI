// Module entry point. mff-core's auto-loader (App_frontend/src/core/moduleLoader.js)
// finds this file and calls register(coreApi) once at app startup - see
// docs/MFF-Core_module-core-api.md for the full coreApi contract. This file is
// the ONLY place this module's frontend talks to core.
//
// One Dashboard tab ("AI", menu icon "AI", Focus mode allowed) with a direct sidebar button (sidebarEntry), as
// docs/MFF-Core_module-ui-guide.md recommends. No pageKey here: who may use
// the chat is core's module access. The Setup sub-tab is the manifest page
// "setup" and is shown only to users core grants it (see Dashboard.js).
import Dashboard from './components/Dashboard';
import manifest from '../module.manifest.json';
import { setCoreDates } from './components/dates';

export function register(coreApi) {
  // Day month year dates from core's shared formatter (core >= 0.1.247); older core: our own.
  setCoreDates(coreApi.dates);
  // Core >= 0.1.275: a menu icon, and Focus mode (the chat and the image review use the whole
  // screen). An older core has no focusMode and ignores these fields.
  const layout = coreApi.focusMode === true ? { icon: 'AI', focus: true } : {};
  coreApi.registerDashboardTab(manifest.id, {
    key: manifest.id,
    label: manifest.label,
    sidebarEntry: true,
    ...layout,
    component: () => <Dashboard coreApi={coreApi} />
  });
}
