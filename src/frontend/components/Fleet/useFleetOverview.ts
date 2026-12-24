'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FleetEvent, FleetOverview, FleetProblem } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useDebouncedCallback, useInterval, useTimeout } from '@/frontend/hooks/timing';
import { useLatest } from '@/frontend/hooks/useLatest';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import type { ChangeTopic } from '@/shared/types/changes';
import { FLEET_API, fleetRequest, made } from './api';
import { usePageHidden } from './visibility';

export type FleetLiveState = 'connecting' | 'live' | 'reconnecting';
export type FleetEventListener = (event: FleetEvent) => void;

export interface FleetOverviewState {
  overview: FleetOverview | null;
  /** True until the first answer (or failure). */
  loading: boolean;
  /** The last refresh failed: shown as a banner, never silently. */
  problem: FleetProblem | null;
  refreshedAt: number | null;
  live: FleetLiveState;
  /** Recent events, oldest first. */
  events: FleetEvent[];
  /**
   * Reads the overview again; `fresh` asks every linked machine again instead of using descriptions up to 30 s old.
   * Asked while a read is on its way, it reads once more after that one, so a change just saved always shows.
   */
  refresh: (options?: { fresh?: boolean }) => Promise<boolean>;
  /** Live events as they arrive (for pulses on the map). */
  subscribe: (listener: FleetEventListener) => () => void;
}

const KEEP_EVENTS = 200;
const REFRESH_AFTER_MS = 600;
/** What the picture shows of this machine, and what the others said. This machine's part is kept for 15 s on the server. */
const SHOWN: readonly ChangeTopic[] = ['agents', 'chats', 'fleet', 'meetings', 'models', 'personas', 'servers', 'teams'];
const READS_APART_MS = 15_000;
const OVERVIEW_TIMEOUT_MS = 20_000;
/** While the server reads a provider account again (#1976), the overview is read this often to show the answer. */
const ACCOUNT_READING_POLL_MS = 5_000;
const REFRESH_KINDS = new Set<FleetEvent['kind']>([
  'machine.linked', 'machine.unlinked', 'machine.introduced', 'machine.named', 'machine.state', 'machine.reachable', 'machine.created', 'machine.deleted',
  'swarm', 'problem', 'copy', 'in-step',
]);
/** Events that change what another machine holds, so its counts are asked again instead of read from the cache. */
const FRESH_KINDS = new Set<FleetEvent['kind']>(['copy', 'in-step', 'swarm']);

/** The server-sent event name `GET /api/fleet/events` uses for every `FleetEvent`. */
export const FLEET_EVENT_NAME = 'fleet';

/** Waits before the live connection is opened again: 1 s, 2 s, 4 s … at most 30 s, for as long as it keeps failing. */
export function reconnectDelayMs(attempt: number): number {
  return Math.min(30_000, 1_000 * 2 ** Math.max(0, attempt));
}

/** Both lists together, each event once, oldest first, the newest `KEEP_EVENTS` kept. */
export function mergeEvents(current: readonly FleetEvent[], incoming: readonly FleetEvent[]): FleetEvent[] {
  const byId = new Map<string, FleetEvent>();
  for (const event of [...current, ...incoming]) byId.set(event.id, event);
  return [...byId.values()].sort((a, b) => a.at.localeCompare(b.at)).slice(-KEEP_EVENTS);
}

export function parseFleetEvent(data: unknown): FleetEvent | null {
  if (typeof data !== 'string') return null;
  let value: unknown;
  try { value = JSON.parse(data); } catch { return null; }
  if (!value || typeof value !== 'object') return null;
  const event = value as Partial<FleetEvent>;
  if (typeof event.id !== 'string' || typeof event.at !== 'string' || typeof event.kind !== 'string' || typeof event.text !== 'string') return null;
  return event as FleetEvent;
}

function isOverview(value: unknown): value is FleetOverview {
  if (!value || typeof value !== 'object') return false;
  const overview = value as Partial<FleetOverview>;
  return Boolean(overview.thisMachine && typeof overview.thisMachine.machineId === 'string') && Array.isArray(overview.machines);
}

function withDefaults(overview: FleetOverview): FleetOverview {
  return {
    ...overview,
    accounts: Array.isArray(overview.accounts) ? overview.accounts : [],
    swarms: Array.isArray(overview.swarms) ? overview.swarms : [],
    events: Array.isArray(overview.events) ? overview.events : [],
  };
}

/**
 * The whole fleet as `GET /api/fleet` describes it, read again when something in it changed. Live events come over a
 * stream that is open while the page can be seen; when it drops it is opened again with a growing pause, or as soon as
 * the fleet could be read, and brings what happened meanwhile. A failed read keeps the last picture, reports the problem and is tried again.
 */
export function useFleetOverview(): FleetOverviewState {
  const { t } = useI18n();
  const translate = useLatest(t);
  const [overview, setOverview] = useState<FleetOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const [refreshedAt, setRefreshedAt] = useState<number | null>(null);
  const [live, setLive] = useState<FleetLiveState>('connecting');
  const [liveEvents, setLiveEvents] = useState<FleetEvent[]>([]);
  const [retryDelay, setRetryDelay] = useState<number | null>(null);
  const [connection, setConnection] = useState(0);
  const attempts = useRef(0);
  const listeners = useRef(new Set<FleetEventListener>());
  const inFlight = useRef<Promise<boolean> | null>(null);
  const next = useRef<{ promise: Promise<boolean>; fresh: boolean } | null>(null);
  const lastEventId = useRef<string | null>(null);
  const freshWanted = useRef(false);

  const read = useCallback((fresh: boolean): Promise<boolean> => {
    const url = fresh ? `${FLEET_API.overview}?refresh=1` : FLEET_API.overview;
    const run: Promise<boolean> = fleetRequest<FleetOverview>(url, { timeoutMs: OVERVIEW_TIMEOUT_MS }, translate.current).then((result) => {
      if (result.ok && isOverview(result.data)) {
        setOverview(withDefaults(result.data));
        setProblem(null);
        setRefreshedAt(Date.now());
        setRetryDelay((pause) => (pause === null ? null : 0));
        return true;
      }
      setProblem(result.ok
        ? made('INTERNAL', translate.current('fleet.problem.unreadable'), { action: translate.current('fleet.problem.tryAgainAction') })
        : result.problem);
      return false;
    }).finally(() => {
      if (inFlight.current === run) inFlight.current = null;
      setLoading(false);
    });
    inFlight.current = run;
    return run;
  }, [translate]);

  const refresh = useCallback(({ fresh = false }: { fresh?: boolean } = {}): Promise<boolean> => {
    const queued = next.current;
    if (queued) {
      queued.fresh ||= fresh;
      return queued.promise;
    }
    const running = inFlight.current;
    if (!running) return read(fresh);
    const following = { fresh, promise: running };
    const readAfter = () => {
      next.current = null;
      return read(following.fresh);
    };
    following.promise = running.then(readAfter, readAfter);
    next.current = following;
    return following.promise;
  }, [read]);

  const refreshSoon = useDebouncedCallback(() => {
    const fresh = freshWanted.current;
    freshWanted.current = false;
    void refresh({ fresh });
  }, REFRESH_AFTER_MS);

  useUpToDate(SHOWN, refresh, { apartMs: READS_APART_MS });

  const hidden = usePageHidden();
  useEffect(() => {
    if (hidden || typeof EventSource !== 'function') return undefined;
    const after = lastEventId.current;
    const source = new EventSource(after ? `${FLEET_API.events}?after=${encodeURIComponent(after)}` : FLEET_API.events);
    source.onopen = () => {
      setLive('live');
      attempts.current = 0;
    };
    const receive = (message: MessageEvent) => {
      const event = parseFleetEvent(message.data);
      if (!event) return;
      lastEventId.current = event.id;
      if (event.kind !== 'rpc') setLiveEvents((current) => mergeEvents(current, [event]));
      for (const listener of listeners.current) listener(event);
      if (FRESH_KINDS.has(event.kind)) freshWanted.current = true;
      if (REFRESH_KINDS.has(event.kind)) refreshSoon();
    };
    source.addEventListener(FLEET_EVENT_NAME, receive);
    source.onmessage = receive;
    source.onerror = () => {
      source.close();
      setLive('reconnecting');
      setRetryDelay(reconnectDelayMs(attempts.current));
      attempts.current += 1;
    };
    return () => source.close();
  }, [connection, hidden, refreshSoon]);

  useTimeout(() => {
    setRetryDelay(null);
    setConnection((value) => value + 1);
  }, retryDelay);

  const accountReading = Boolean(overview?.accounts.some((account) => account.reading));
  useInterval(() => { void refresh(); }, accountReading ? ACCOUNT_READING_POLL_MS : null);

  const subscribe = useCallback((listener: FleetEventListener) => {
    listeners.current.add(listener);
    return () => { listeners.current.delete(listener); };
  }, []);

  const events = useMemo(() => mergeEvents(overview?.events ?? [], liveEvents), [overview?.events, liveEvents]);

  return { overview, loading, problem, refreshedAt, live, events, refresh, subscribe };
}
