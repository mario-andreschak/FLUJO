import { useCallback, useState } from 'react';
import { useInterval } from '@/frontend/hooks/timing';
import { useLatest } from '@/frontend/hooks/useLatest';
import { OWNER_ACTION_HEADERS } from '@/frontend/utils/ownerAction';
import { FACTORY_FLEET_REQUEST_FINAL, type FactoryFleetRequestKind, type FactoryFleetRequestStatus } from '@/shared/types/factoryFleets';

export interface FactoryRequestFields { why?: string; text?: string; machines?: number; machine?: string; reasoningEffort?: string; issues?: number[]; taskId?: string; freshTeam?: boolean }

/** A change the person asked for, as it goes: sending → waiting/queued/running → done/failed/refused. */
export interface FactoryChange {
  key: string;
  fleetId: string;
  kind: FactoryFleetRequestKind;
  fields: FactoryRequestFields;
  /** What the page says it is, e.g. "New size" or "Cancel velita-412". */
  label: string;
  requestId: string | null;
  status: FactoryFleetRequestStatus | 'sending' | 'not-sent';
  text: string;
  finishedAt?: number;
}

const POLL_MS = 5_000;
/** Finished changes stay on the page this long. */
const KEEP_FINISHED_MS = 120_000;
export const FACTORY_CONTROL_URL = '/api/factory-observatory/fleets';

const newRequestId = () => `flujo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * Files changes through this FLUJO's server (which holds the control token) and follows each one until the fleet's
 * operator says done, failed or refused. `onFinished` runs when one finishes, so the page can show the new state.
 */
export function useFactoryRequests(onFinished: () => void) {
  const [changes, setChanges] = useState<FactoryChange[]>([]);
  const finished = useLatest(onFinished);
  const update = (key: string, patch: Partial<FactoryChange>) => setChanges((all) => all.map((change) => change.key === key ? { ...change, ...patch } : change));

  const file = useCallback(async (fleetId: string, kind: FactoryFleetRequestKind, fields: FactoryRequestFields, label: string): Promise<void> => {
    const key = newRequestId();
    setChanges((all) => [...all, { key, fleetId, kind, fields, label, requestId: null, status: 'sending', text: '' }]);
    try {
      const response = await fetch(FACTORY_CONTROL_URL, {
        method: 'POST', cache: 'no-store', headers: OWNER_ACTION_HEADERS,
        body: JSON.stringify({ fleet: fleetId, kind, requestId: key, ...fields }),
      });
      const body = await response.json().catch(() => null) as { request?: { id: string; status: FactoryFleetRequestStatus; text: string }; error?: { message?: string } } | null;
      if (!response.ok || !body?.request) {
        update(key, { status: 'not-sent', text: body?.error?.message ?? `HTTP ${response.status}`, finishedAt: Date.now() });
        return;
      }
      update(key, { requestId: body.request.id, status: body.request.status, text: body.request.text });
    } catch {
      update(key, { status: 'not-sent', text: '', finishedAt: Date.now() });
    }
  }, []);

  const poll = useCallback(async () => {
    const open = changes.filter((change) => change.requestId && !change.finishedAt);
    let anyFinished = false;
    await Promise.all(open.map(async (change) => {
      const response = await fetch(`${FACTORY_CONTROL_URL}?fleet=${encodeURIComponent(change.fleetId)}&request=${encodeURIComponent(change.requestId!)}`, { cache: 'no-store' }).catch(() => null);
      const body = response?.ok ? await response.json().catch(() => null) as { request?: { status: FactoryFleetRequestStatus; text: string } } | null : null;
      if (!body?.request) return;
      const done = FACTORY_FLEET_REQUEST_FINAL.includes(body.request.status);
      if (done) anyFinished = true;
      update(change.key, { status: body.request.status, text: body.request.text, ...(done ? { finishedAt: Date.now() } : {}) });
    }));
    setChanges((all) => all.filter((change) => !change.finishedAt || Date.now() - change.finishedAt < KEEP_FINISHED_MS));
    if (anyFinished) finished.current();
  }, [changes, finished]);

  useInterval(() => { void poll(); }, changes.length ? POLL_MS : null);
  return { changes, file };
}
