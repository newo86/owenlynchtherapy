'use client';

import { useCallback, useEffect, useState } from 'react';
import { adminFetch } from './api';
import type { AgreementStatus } from './agreementStatus';

/** Latest "sign the agreement again" status per client. `available` is false
 *  when the one-off database update hasn't been applied (the buttons then say
 *  so; nothing else is affected). */
export function useAgreements() {
  const [statuses, setStatuses] = useState<Map<string, AgreementStatus>>(new Map());
  const [available, setAvailable] = useState(true);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await adminFetch('/api/admin/agreements', { cache: 'no-store' });
      if (!res.ok) return null;
      return await res.json() as { available?: boolean; statuses?: AgreementStatus[] };
    } catch { return null; /* the card still works; statuses read "Not sent" */ }
  }, []);

  const apply = useCallback((json: Awaited<ReturnType<typeof load>>) => {
    if (json) {
      setAvailable(json.available !== false);
      setStatuses(new Map((json.statuses ?? []).map(s => [s.client_id, s])));
    }
    setLoaded(true);
  }, []);

  const reload = useCallback(async () => { apply(await load()); }, [load, apply]);

  useEffect(() => {
    let live = true;
    void load().then(json => { if (live) apply(json); });
    return () => { live = false; };
  }, [load, apply]);
  return { statuses, available, loaded, reload };
}
