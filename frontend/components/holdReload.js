// Holds core's automatic page reload after an update (core >= 0.1.266) while a
// reload would lose work that page state does not keep. On an older core it
// does nothing. `reason` is shown to the person in core's notice.
import { useEffect } from 'react';

export default function useHold(coreApi, active, reason) {
  useEffect(() => {
    if (!active || !coreApi || typeof coreApi.holdReload !== 'function') return undefined;
    const release = coreApi.holdReload(reason);
    return () => { if (typeof release === 'function') release(); };
  }, [coreApi, active, reason]);
}
