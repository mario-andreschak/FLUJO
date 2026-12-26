import { isPrivateNetworkHost } from '@/backend/services/fleet/addressKinds';
import { agentCapacityNow, machineFacts } from './agentCapacityNow';

/**
 * The waiting line for helpers and background child agents (#1706).
 *
 * A background child never gets "limit reached": it waits for a free place and
 * says so. How many work at once grows with the machine (Settings can change
 * it), and each provider has its own share on top: an agent CLI such as Claude
 * Code or Codex runs a whole program per helper, and a model on this computer
 * answers one request at a time anyway. The line is fair: when a place frees,
 * the waiter whose chat has the fewest places goes first, so one large
 * workflow does not keep another chat's single child waiting. Every place is
 * given back by its owner in `finally`, and a stopped waiter leaves the line,
 * so nothing stays taken until a restart.
 */

export interface BackgroundPlaceRequest {
  /** Fairness group: the chat whose work this is (its top conversation). */
  owner: string;
  /** The provider share this work counts against (see {@link providerPlaceKey}). */
  provider?: string;
  signal?: AbortSignal;
  /** Called once when the request has to wait. */
  onWaiting?: () => void;
}

export interface BackgroundPlace {
  readonly waitedMs: number;
  release(): void;
}

export class BackgroundPlaceStopped extends Error {
  constructor() {
    super('Stopped while waiting for a free place.');
    this.name = 'BackgroundPlaceStopped';
  }
}

interface Waiter {
  owner: string;
  provider?: string;
  arrived: number;
  order: number;
  grant: () => void;
}

interface PlaceState {
  running: number;
  byOwner: Map<string, number>;
  byProvider: Map<string, number>;
  waiters: Waiter[];
  order: number;
}

const host = globalThis as typeof globalThis & { __flujoBackgroundPlaces?: PlaceState };
const state: PlaceState = host.__flujoBackgroundPlaces ??= {
  running: 0, byOwner: new Map(), byProvider: new Map(), waiters: [], order: 0,
};

const GiB = 1024 ** 3;
const LOCAL_HOSTS = /^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?|0\.0\.0\.0|host\.docker\.internal)$/i;
const AGENT_CLI_ADAPTERS = new Set(['claude-cli', 'codex-cli', 'antigravity-cli']);

/** The person's own AI server, on this computer or in their network. Most answer one request at a time. */
export function ownServerOf(model: { provider?: string; baseUrl?: string } | undefined): string | undefined {
  const url = model?.baseUrl && URL.canParse(model.baseUrl) ? new URL(model.baseUrl) : undefined;
  if (url && (LOCAL_HOSTS.test(url.hostname) || isPrivateNetworkHost(url.hostname))) return url.host;
  return model?.provider === 'ollama' ? 'ollama' : undefined;
}

/** Which provider share a model counts against. */
export function providerPlaceKey(model: { provider?: string; adapter?: string; baseUrl?: string } | undefined): string | undefined {
  if (!model) return undefined;
  if (model.adapter && AGENT_CLI_ADAPTERS.has(model.adapter)) return `cli:${model.adapter}`;
  if (model.provider === 'claude-subscription') return 'cli:claude-cli';
  if (model.provider === 'codex') return 'cli:codex-cli';
  if (model.provider === 'antigravity-cli') return 'cli:antigravity-cli';
  if (model.baseUrl) {
    try {
      const url = new URL(model.baseUrl);
      if (LOCAL_HOSTS.test(url.hostname)) return `local:${url.host}`;
    } catch {
      // An unreadable address counts as the provider's own share.
    }
  }
  if (model.provider === 'ollama') return 'local:ollama';
  return model.provider ? `api:${model.provider}` : undefined;
}

/**
 * Places one provider share may use. An agent CLI runs a program per helper,
 * so it gets one place per 8 GB of memory (one to four); a model on this
 * computer two; a cloud API the whole number.
 */
export function providerPlaceLimit(provider: string | undefined, total: number = agentCapacityNow().maxHelpers): number {
  if (!provider) return total;
  if (provider.startsWith('cli:')) {
    return Math.min(total, Math.max(1, Math.min(4, Math.floor(machineFacts().totalMemoryBytes / (8 * GiB)))));
  }
  if (provider.startsWith('local:')) return Math.min(total, 2);
  return total;
}

function fits(waiter: Pick<Waiter, 'provider'>, total: number): boolean {
  if (state.running >= total) return false;
  if (!waiter.provider) return true;
  return (state.byProvider.get(waiter.provider) ?? 0) < providerPlaceLimit(waiter.provider, total);
}

function bump(map: Map<string, number>, key: string | undefined, delta: number): void {
  if (!key) return;
  const next = (map.get(key) ?? 0) + delta;
  if (next > 0) map.set(key, next);
  else map.delete(key);
}

function take(owner: string, provider: string | undefined): () => void {
  state.running++;
  bump(state.byOwner, owner, 1);
  bump(state.byProvider, provider, 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    state.running--;
    bump(state.byOwner, owner, -1);
    bump(state.byProvider, provider, -1);
    grantWaiting();
  };
}

/** Let in every waiter that fits now: fewest places in its chat first, then the longest wait. */
function grantWaiting(): void {
  const total = agentCapacityNow().maxHelpers;
  for (;;) {
    const candidates = state.waiters.filter(waiter => fits(waiter, total));
    if (candidates.length === 0) return;
    candidates.sort((a, b) => (state.byOwner.get(a.owner) ?? 0) - (state.byOwner.get(b.owner) ?? 0) || a.order - b.order);
    const next = candidates[0];
    state.waiters.splice(state.waiters.indexOf(next), 1);
    next.grant();
  }
}

/** Take a place now, or wait in line for one. Rejects only when the request is stopped. */
export function acquireBackgroundPlace(request: BackgroundPlaceRequest): Promise<BackgroundPlace> {
  const started = Date.now();
  if (request.signal?.aborted) return Promise.reject(new BackgroundPlaceStopped());
  const total = agentCapacityNow().maxHelpers;
  if (state.waiters.length === 0 && fits(request, total)) {
    return Promise.resolve({ waitedMs: 0, release: take(request.owner, request.provider) });
  }
  return new Promise<BackgroundPlace>((resolve, reject) => {
    const onAbort = () => {
      const index = state.waiters.indexOf(waiter);
      if (index >= 0) state.waiters.splice(index, 1);
      reject(new BackgroundPlaceStopped());
      // A stopped waiter at the front may have kept a smaller one waiting.
      grantWaiting();
    };
    const waiter: Waiter = {
      owner: request.owner,
      provider: request.provider,
      arrived: started,
      order: state.order++,
      grant: () => {
        request.signal?.removeEventListener('abort', onAbort);
        resolve({ waitedMs: Date.now() - started, release: take(request.owner, request.provider) });
      },
    };
    request.signal?.addEventListener('abort', onAbort, { once: true });
    state.waiters.push(waiter);
    try { request.onWaiting?.(); } catch { /* a status note never blocks the wait */ }
    // The number may have grown in Settings since the last release.
    grantWaiting();
  });
}

/** Let waiters in after Settings raised the number of places. */
export function recheckBackgroundPlaces(): void {
  grantWaiting();
}

export function backgroundPlaceDiagnostics(): { capacity: number; running: number; waiting: number; byProvider: Record<string, number> } {
  return {
    capacity: agentCapacityNow().maxHelpers,
    running: state.running,
    waiting: state.waiters.length,
    byProvider: Object.fromEntries(state.byProvider),
  };
}
