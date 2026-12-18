// User help: core's HelpIcon ("?" that opens the help panel at a page and anchor) and HelpTip
// (a hover tip from docs/help/ai/tips.md), bound to this module. The help pages are
// docs/help/ai/<page>.md: "ai" (Chat), "training" and "setup" (manifest pages).
// The bound components are made once per coreApi, so they keep their identity between renders.
import React from 'react';

const MODULE = 'ai';
const cache = new WeakMap();

export default function useHelp(coreApi) {
  let bound = cache.get(coreApi);
  if (!bound) {
    const { HelpIcon: Icon, HelpTip: Tip } = coreApi.ui;
    bound = {
      HelpIcon: props => <Icon module={MODULE} {...props} />,
      HelpTip: props => <Tip module={MODULE} {...props} />
    };
    cache.set(coreApi, bound);
  }
  return bound;
}
