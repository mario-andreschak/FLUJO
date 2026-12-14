'use client';

import { useEffect, useState } from 'react';

/**
 * Whether the FACTORY view has something to show: this FLUJO was started with the
 * FACTORY settings or swarm fleet settings, or a chat of this workspace has a team (#1706). Stays false
 * until the server answers, so the view is offered only where it can show something.
 */
export function useFactoryConfigured(): boolean {
  const [configured, setConfigured] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/factory-observatory?status', { cache: 'no-store', signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return false;
        const body = await response.json().catch(() => null) as { configured?: boolean; chatTeams?: number; fleets?: boolean } | null;
        return body?.configured === true || body?.fleets === true || (body?.chatTeams ?? 0) > 0;
      })
      .then(setConfigured)
      .catch(() => undefined);
    return () => controller.abort();
  }, []);
  return configured;
}
