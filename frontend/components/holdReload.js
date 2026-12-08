// Holds core's automatic page reload after an update (core >= 0.1.266) only while a
// reload would really lose work that page state does not keep (a recording, an upload,
// a draft too large for page state); released as soon as it would not. Core 0.1.342
// reloads silently when the hold ends and no longer shows `reason`. On an older core it
// does nothing.
import { useEffect } from 'react';

export default function useHold(coreApi, active, reason) {
  useEffect(() => {
    if (!active || !coreApi || typeof coreApi.holdReload !== 'function') return undefined;
    const release = coreApi.holdReload(reason);
    return () => { if (typeof release === 'function') release(); };
  }, [coreApi, active, reason]);
}
