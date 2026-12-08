'use client';

import { useEffect, useState } from 'react';

/**
 * Whether this FLUJO was started with the FACTORY settings. Stays false until the
 * server answers, so the FACTORY view is offered only where it can show something.
 */
export function useFactoryConfigured(): boolean {
  const [configured, setConfigured] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/factory-observatory?status', { cache: 'no-store', signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return false;
        const body = await response.json().catch(() => null) as { configured?: boolean } | null;
        return body?.configured === true;
      })
      .then(setConfigured)
      .catch(() => undefined);
    return () => controller.abort();
  }, []);
  return configured;
}
