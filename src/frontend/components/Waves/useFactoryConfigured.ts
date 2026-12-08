'use client';

import { useEffect, useState } from 'react';

/**
 * Whether this FLUJO is connected to a FACTORY swarm. Stays false until the
 * observatory answers with a snapshot or says a configured FACTORY is down, so the
 * FACTORY view is offered only where it can show something.
 */
export function useFactoryConfigured(): boolean {
  const [configured, setConfigured] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/factory-observatory', { cache: 'no-store', signal: controller.signal })
      .then(async (response) => {
        if (response.ok) return true;
        const body = await response.json().catch(() => null) as { error?: string } | null;
        return body?.error === 'FACTORY_UNAVAILABLE';
      })
      .then(setConfigured)
      .catch(() => undefined);
    return () => controller.abort();
  }, []);
  return configured;
}
