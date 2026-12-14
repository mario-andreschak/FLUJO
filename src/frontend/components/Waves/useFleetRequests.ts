'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useInterval } from '@/frontend/hooks/timing';
import { FACTORY_FLEET_REQUEST_FINAL, type FactoryFleetRequestKind, type FactoryFleetRequestStatus } from '@/shared/types/factoryFleets';

/** A change the owner made on a fleet card, as it goes: sending → waiting/queued/running → done/failed/refused. */
export interface FleetChange {
  key: string;
  fleetId: string;
  kind: FactoryFleetRequestKind;
  /** What the card says it is, e.g. "New size" or "Cancel velita-412". */
  label: string;
  requestId: string | null;
  status: FactoryFleetRequestStatus | 'sending' | 'not-sent';
  text: string;
  finishedAt?: number;
}

const POLL_MS = 5_000;
const KEEP_FINISHED_MS = 120_000;
export const FLEET_CONTROL_URL = '/api/factory-observatory/fleets';
/** Marks a request as one of FLUJO's own pages (see assertOwnerWriteRequest). */
export const OWNER_ACTION_HEADERS = { 'Content-Type': 'application/json', 'X-Flujo-Owner-Action': '1' } as const;

const newRequestId = () => `flujo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * Files changes through this FLUJO's server (which holds the control token) and follows each one until the fleet's
 * operator says done, failed or refused. `onFinished` runs when one finishes, so the card can show the new state.
 */
export function useFleetRequests(onFinished: () => void) {
  const [changes, setChanges] = useState<FleetChange[]>([]);
  const finished = useRef(onFinished);
  useEffect(() => { finished.current = onFinished; }, [onFinished]);
  const update = (key: string, patch: Partial<FleetChange>) => setChanges((all) => all.map((change) => change.key === key ? { ...change, ...patch } : change));

  const file = useCallback(async (fleetId: string, kind: FactoryFleetRequestKind, fields: Record<string, unknown>, label: string): Promise<boolean> => {
    const key = newRequestId();
    setChanges((all) => [...all, { key, fleetId, kind, label, requestId: null, status: 'sending', text: '' }]);
    try {
      const response = await fetch(FLEET_CONTROL_URL, {
        method: 'POST', cache: 'no-store', headers: OWNER_ACTION_HEADERS,
        body: JSON.stringify({ fleet: fleetId, kind, requestId: key, ...fields }),
      });
      const body = await response.json().catch(() => null) as { request?: { id: string; status: FactoryFleetRequestStatus; text: string }; error?: { message?: string } } | null;
      if (!response.ok || !body?.request) {
        update(key, { status: 'not-sent', text: body?.error?.message ?? `HTTP ${response.status}`, finishedAt: Date.now() });
        return false;
      }
      update(key, { requestId: body.request.id, status: body.request.status, text: body.request.text });
      return true;
    } catch {
      update(key, { status: 'not-sent', text: '', finishedAt: Date.now() });
      return false;
    }
  }, []);

  const poll = useCallback(async () => {
    const open = changes.filter((change) => change.requestId && !change.finishedAt);
    let anyFinished = false;
    await Promise.all(open.map(async (change) => {
      const response = await fetch(`${FLEET_CONTROL_URL}?fleet=${encodeURIComponent(change.fleetId)}&request=${encodeURIComponent(change.requestId!)}`, { cache: 'no-store' }).catch(() => null);
      const body = response?.ok ? await response.json().catch(() => null) as { request?: { status: FactoryFleetRequestStatus; text: string } } | null : null;
      if (!body?.request) return;
      const done = FACTORY_FLEET_REQUEST_FINAL.includes(body.request.status);
      if (done) anyFinished = true;
      update(change.key, { status: body.request.status, text: body.request.text, ...(done ? { finishedAt: Date.now() } : {}) });
    }));
    // Finished changes stay on the card a while, then go.
    setChanges((all) => all.filter((change) => !change.finishedAt || Date.now() - change.finishedAt < KEEP_FINISHED_MS));
    if (anyFinished) finished.current();
  }, [changes]);

  useInterval(() => { void poll(); }, changes.length ? POLL_MS : null);
  return { changes, file };
}
