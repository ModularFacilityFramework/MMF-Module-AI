// Holds core's automatic page reload after an update only while a reload would really lose work
// that page state does not keep (a recording, an upload, a draft too large for page state);
// released as soon as it would not. Core reloads silently when the hold ends.
import { useEffect } from 'react';

export default function useHold(coreApi, active, reason) {
  useEffect(() => {
    if (!active) return undefined;
    return coreApi.holdReload(reason);
  }, [coreApi, active, reason]);
}
