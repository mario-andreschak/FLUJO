"use client";

import { onCameBack, tryAtOnce } from '@/frontend/services/changes';
import { knownWorkspaces } from '@/frontend/utils/knownWorkspaces';
import { discoverWorkspaces, pauseAfterFailure } from '@/frontend/utils/workspaceDiscovery';
import { getSelectedWorkspace } from '@/frontend/utils/workspaceSelection';
import type { GoneWorkspace } from '@/shared/types/gone';
import { deletedWorkspace } from './goneWorkspace';
import { mayNow } from './rights';

/** Why this page shows nothing any more: nobody is signed in, or the person may not open the workspace. */
export type AccessEnd =
  | { why: 'sign-in' }
  | { why: 'workspace'; others: ReadonlySet<string>; deleted?: GoneWorkspace };

const WORKSPACES = '/api/workspaces';

let isWatching = false;
let person: string | undefined;
let end: AccessEnd | undefined;
let checking: Promise<void> | undefined;
const watchers = new Set<() => void>();
const waiting = new Set<() => void>();

function tell(next: AccessEnd | undefined): void {
  const isBack = end !== undefined && !next;
  end = next;
  watchers.forEach((watcher) => watcher());
  if (next) return;
  const held = [...waiting];
  waiting.clear();
  held.forEach((goOn) => goOn());
  // The connection was refused meanwhile, each time with a longer pause until the next try.
  if (isBack) tryAtOnce();
}

const pause = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** An answer that says nothing about the person is asked for again as long as a refused request waits for it. */
async function readAccess(): Promise<void> {
  for (let failures = 1; ; failures += 1) {
    const answer = await discoverWorkspaces({ patienceMs: 0 });
    if (answer.kind === 'account-sign-in') return tell({ why: 'sign-in' });
    if (answer.kind === 'ready') {
      if (answer.person !== person) return window.location.reload();
      if (answer.names.has(getSelectedWorkspace())) return tell(undefined);
      return tell({ why: 'workspace', others: answer.names, deleted: await deletedWorkspace(getSelectedWorkspace()) });
    }
    if (waiting.size === 0) return;
    await pause(pauseAfterFailure(failures));
  }
}

export const accessWatch = {
  get: (): AccessEnd | undefined => end,
  watch(watcher: () => void): () => void {
    watchers.add(watcher);
    return () => { watchers.delete(watcher); };
  },
  /** Reads again what the person may do here. */
  check(): Promise<void> {
    if (!isWatching) return Promise.resolve();
    return checking ??= readAccess().finally(() => { checking = undefined; });
  },
  /** Somebody who was only allowed to look may change things again. */
  async untilMayEdit(): Promise<void> {
    await accessWatch.check();
    return new Promise((resolve) => {
      const look = () => {
        if (!mayNow('edit')) return;
        stop();
        resolve();
      };
      const stop = knownWorkspaces.watch(look);
      look();
    });
  },
};

/** The person at this page, where several people can sign in. It stays the same until the page loads anew. */
export const whoIAm = (): string | undefined => person;

type Loss = 'ended' | 'less';

async function lossIn(response: Response): Promise<Loss | undefined> {
  if (![401, 403, 404].includes(response.status)) return undefined;
  const { code } = await response.clone().json().catch(() => ({})) as { code?: unknown };
  if (code === 'ACCOUNT_SIGN_IN_REQUIRED') return 'ended';
  if (code === 'TEAM_VIEW_ONLY') return 'less';
  if (code !== 'UNKNOWN_WORKSPACE') return undefined;
  const asked = new URL(response.url || '/', window.location.origin).searchParams.get('workspace');
  return asked === null || asked === getSelectedWorkspace() ? 'ended' : undefined;
}

function untilAccess(ms: number, signal: AbortSignal | null | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    const goOn = () => setTimeout(resolve, ms);
    waiting.add(goOn);
    signal?.addEventListener('abort', () => {
      waiting.delete(goOn);
      reject(signal.reason);
    }, { once: true });
  });
}

/**
 * A request that was refused because the sign-in ended or the workspace is closed to the person waits and is sent
 * again once they are back. So no page takes it for a thing that is gone, and what was typed is saved then.
 */
export function startAccessWatch(who: string | undefined): void {
  person = who;
  if (isWatching) return;
  isWatching = true;
  onCameBack(() => { void accessWatch.check(); });
  const send = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const asRequest = typeof input === 'object' && 'url' in input ? input : undefined;
    const signal = init?.signal ?? asRequest?.signal;
    const { pathname } = new URL(asRequest?.url ?? String(input), window.location.origin);
    for (let refusals = 1; ; refusals += 1) {
      const response = await send(asRequest?.clone() ?? input, init);
      const loss = await lossIn(response);
      if (loss) void accessWatch.check();
      if (loss !== 'ended' || pathname === WORKSPACES) return response;
      await untilAccess(pauseAfterFailure(refusals), signal);
    }
  };
}
