'use client';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ALLOWANCE_MAX_AGE_MS, isSubscriptionAllowance, type WorkspaceAllowance } from '@/shared/types/model/allowance';
import { getSelectedWorkspace, onWorkspaceChanged, withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { ENCRYPTION_UNLOCKED_EVENT } from '@/frontend/utils/encryptionLock';
import { MODEL_CATALOG_CHANGED_EVENT } from '@/frontend/services/model';
import { useTimeout } from '@/frontend/hooks/timing';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';

/** The least time between two reads of the cached snapshot while runs report new readings. */
const REREADS_APART_MS = 60_000;

type Snapshot = WorkspaceAllowance & { entities?: { flows: Record<string, string[]>; personas: Record<string, string[]> } };
interface AllowanceContextValue {
  snapshot: Snapshot | null; loading: boolean; failed: boolean; now: number;
  refresh(modelIds?: string[]): Promise<unknown>; ensureFresh(modelIds?: string[]): Promise<void>; observe(): () => void;
}
// Browsers run a timer at once when its delay does not fit in 32 bits.
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;
const Context = createContext<AllowanceContextValue>({ snapshot: null, loading: false, failed: false, now: Date.now(), refresh: async () => {}, ensureFresh: async () => {}, observe: () => () => {} });
export const useAllowance = () => useContext(Context);

/** One snapshot serves every card. Visible subscription displays collect missing
 * readings and keep observing the cache, including observations made during runs. */
export function AllowanceProvider({ children }: { children: ReactNode }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [observers, setObservers] = useState(0);
  const [askedAt, setAskedAt] = useState<number | null>(null);
  const lastCollection = useRef(new Map<string, number>());
  const current = useRef<{ workspace: string; controller: AbortController; pending: Promise<boolean>; refresh: boolean; modelIds?: string[] } | null>(null);
  const load = useCallback(function request(workspace: string, refresh = false, modelIds?: string[], silent = false): Promise<unknown> {
    if (current.current?.workspace === workspace && !current.current.controller.signal.aborted) {
      // A click during the initial cached GET must still perform its requested check.
      const active = current.current;
      const coversSelection = !active.modelIds || (modelIds && modelIds.every(id => active.modelIds?.includes(id)));
      if (refresh && (!active.refresh || !coversSelection)) {
        return active.pending.then(() => getSelectedWorkspace() === workspace ? request(workspace, true, modelIds) : undefined);
      }
      return current.current.pending;
    }
    current.current?.controller.abort();
    const controller = new AbortController();
    if (!silent) { setLoading(true); setFailed(false); }
    const pending = (async () => {
      try {
        const response = await fetch(withWorkspaceUrl('/api/model/allowance', workspace), {
          method: refresh ? 'POST' : 'GET', signal: controller.signal,
          ...(refresh && modelIds ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ modelIds }) } : {}),
        });
        if (!response.ok) throw new Error('Allowance snapshot unavailable');
        const data = await response.json() as Snapshot;
        if (!controller.signal.aborted && current.current?.controller === controller) { setNow(Date.now()); setSnapshot(data); setFailed(false); }
        return true;
      } catch {
        // A failed background re-read keeps the last good snapshot on screen.
        if (!silent && !controller.signal.aborted && current.current?.controller === controller) setFailed(true);
        return controller.signal.aborted;
      } finally {
        if (!controller.signal.aborted && current.current?.controller === controller) { current.current = null; setLoading(false); }
      }
    })();
    current.current = { workspace, controller, pending, refresh, modelIds };
    return pending;
  }, []);
  useEffect(() => {
    void load(getSelectedWorkspace());
    const unsubscribe = onWorkspaceChanged(workspace => { current.current?.controller.abort(); setSnapshot(null); void load(workspace); });
    const unlocked = () => { void load(getSelectedWorkspace()); };
    const modelsChanged = () => {
      const workspace = getSelectedWorkspace();
      const active = current.current;
      lastCollection.current.clear();
      // Native collection owns a child until its pipes close. A bundle save
      // must not cancel it and immediately share the same draining task.
      if (active?.workspace === workspace && active.refresh && !active.controller.signal.aborted) {
        void active.pending.then(() => getSelectedWorkspace() === workspace ? load(workspace) : undefined);
        return;
      }
      active?.controller.abort();
      setSnapshot(null);
      void load(workspace);
    };
    window.addEventListener(ENCRYPTION_UNLOCKED_EVENT, unlocked);
    window.addEventListener(MODEL_CATALOG_CHANGED_EVENT, modelsChanged);
    return () => { unsubscribe(); window.removeEventListener(ENCRYPTION_UNLOCKED_EVENT, unlocked); window.removeEventListener(MODEL_CATALOG_CHANGED_EVENT, modelsChanged); current.current?.controller.abort(); };
  }, [load]);
  const observe = useCallback(() => {
    setObservers(count => count + 1);
    return () => { setObservers(count => count - 1); };
  }, []);
  // Background re-reads of the cached snapshot are silent and spaced out: the
  // bars used to flash "Checking…" every 30 s and on every window focus (#1278).
  useUpToDate(['allowance', 'models'], () => load(getSelectedWorkspace(), false, undefined, true), { apartMs: REREADS_APART_MS, enabled: observers > 0 });
  useEffect(() => {
    const seenAgain = () => { if (document.visibilityState !== 'hidden') setNow(Date.now()); };
    document.addEventListener('visibilitychange', seenAgain);
    return () => document.removeEventListener('visibilitychange', seenAgain);
  }, []);
  // `now` moves on when the next reset, retry or staleness deadline passes, or a reading that failed may be tried again. It is set together
  // with each snapshot, so the wait counts from it. Far deadlines wait in steps a timer can hold.
  const nextDeadline = useMemo(() => {
    const deadlines = [askedAt === null ? NaN : askedAt + ALLOWANCE_MAX_AGE_MS, ...(snapshot?.models ?? []).flatMap(row => [row.observedAt ? Date.parse(row.observedAt) + ALLOWANCE_MAX_AGE_MS : NaN, row.retryAt ? Date.parse(row.retryAt) : NaN, ...row.windows.map(window => window.resetAt ? Date.parse(window.resetAt) : NaN)])].filter(deadline => Number.isFinite(deadline) && deadline > now);
    return deadlines.length ? Math.min(...deadlines) : null;
  }, [snapshot, now, askedAt]);
  useTimeout(
    () => setNow(Date.now()),
    nextDeadline === null ? null : Math.min(Math.max(1, nextDeadline - now + 1), MAX_TIMER_DELAY_MS),
    `${nextDeadline}:${now}`,
  );
  const accountKey = useCallback((workspace: string, row: Snapshot['models'][number]) => workspace + ':' + (row.accountGroup ?? row.modelId), []);
  const refresh = useCallback((modelIds?: string[]) => {
    const workspace = getSelectedWorkspace();
    const requested = snapshot?.models.filter(row => isSubscriptionAllowance(row) && (!modelIds || modelIds.includes(row.modelId))) ?? [];
    const keys = new Set(requested.map(row => accountKey(workspace, row)));
    for (const key of keys) lastCollection.current.set(key, Date.now());
    setAskedAt(Date.now());
    const sharedIds = snapshot?.models.filter(row => keys.has(accountKey(workspace, row))).map(row => row.modelId);
    return load(workspace, true, modelIds ? sharedIds : undefined);
  }, [load, snapshot, accountKey]);
  const ensureFresh = useCallback(async (modelIds?: string[]) => {
    if (document.visibilityState === 'hidden') return;
    const workspace = getSelectedWorkspace();
    // A usage-permission refusal is rechecked automatically once its retryAt passes.
    const missing = snapshot?.models.filter(row => isSubscriptionAllowance(row) && row.reason !== 'unsupported'
      && (!row.retryAt || Date.parse(row.retryAt) <= now)
      && (!modelIds || modelIds.includes(row.modelId))
      && Date.now() - (lastCollection.current.get(accountKey(workspace, row)) ?? 0) >= ALLOWANCE_MAX_AGE_MS
      && (row.status !== 'available' || !row.observedAt || now - Date.parse(row.observedAt) >= ALLOWANCE_MAX_AGE_MS
        || row.windows.some(window => window.resetAt && Date.parse(window.resetAt) <= now)));
    if (missing?.length) await refresh(missing.map(row => row.modelId));
  }, [snapshot, now, refresh, accountKey]);
  return <Context.Provider value={{ snapshot, loading, failed, now, refresh, observe, ensureFresh }}>{children}</Context.Provider>;
}
