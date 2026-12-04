// User help (core >= 0.1.303): core's HelpIcon ("?" that opens the help panel at a page and
// anchor) and HelpTip (a hover tip from docs/help/ai/tips.md), bound to this module. Older core:
// HelpIcon draws nothing and HelpTip draws its children unchanged. The help pages are
// docs/help/ai/<page>.md: "ai" (Chat), "training" and "setup" (manifest pages).
// The bound components are made once per coreApi, so they keep their identity between renders.
import React from 'react';

const MODULE = 'ai';
const cache = new WeakMap();

const NoIcon = () => null;
const NoTip = ({ children }) => children || null;

export default function useHelp(coreApi) {
  if (!coreApi || typeof coreApi !== 'object') return { HelpIcon: NoIcon, HelpTip: NoTip };
  let bound = cache.get(coreApi);
  if (!bound) {
    const ui = coreApi.ui || {};
    const Icon = ui.HelpIcon;
    const Tip = ui.HelpTip;
    bound = {
      HelpIcon: Icon ? props => <Icon module={MODULE} {...props} /> : NoIcon,
      HelpTip: Tip ? props => <Tip module={MODULE} {...props} /> : NoTip
    };
    cache.set(coreApi, bound);
  }
  return bound;
}
