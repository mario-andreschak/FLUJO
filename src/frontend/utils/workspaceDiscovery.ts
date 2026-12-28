import { peopleListGone, type PeopleListGone } from '@/frontend/access/peopleListGoneIn';
import type { FolderProblem } from '@/shared/folderProblemTexts';
import { knownWorkspaces } from '@/frontend/utils/knownWorkspaces';
import { DEFAULT_WORKSPACE, isValidWorkspaceName, type WorkspaceInfo } from '@/frontend/utils/workspaceSelection';
import type { InstallMode } from '@/utils/paths';

/** How long discovery keeps retrying slow or failing answers before it shows an error (AGENTS.md: resilience over refusal). */
export const DISCOVERY_PATIENCE_MS = 60_000;
const FIRST_PAUSE_MS = 250;
const LONGEST_PAUSE_MS = 5_000;

interface DiscoveryResponse {
  ok: boolean;
  status: number;
  headers?: { get?: (name: string) => string | null };
  json: () => Promise<unknown>;
}

export type DiscoveryOutcome =
  /** `person`: who is signed in, where people have their own accounts. */
  | { kind: 'ready'; names: Set<string>; person?: string }
  | { kind: 'owner-auth' }
  /** Multi-user mode is on and this browser is not signed in. */
  | { kind: 'account-sign-in' }
  /** People sign in here, but their list is not there. */
  | { kind: 'people-list-gone'; gone: PeopleListGone }
  /** Others can reach FLUJO, but nobody has set up a sign-in, so it answers nobody. */
  | { kind: 'no-sign-in'; installMode?: InstallMode }
  /** FLUJO cannot use the file with the owner's sign-in, or nothing in it is valid any more. */
  | { kind: 'owner-file-unusable'; installMode?: InstallMode }
  | { kind: 'unavailable' }
  /** FLUJO answers, but not at this address: `itsComputer` when it opens only on the computer it runs on. */
  | { kind: 'not-open-here'; itsComputer: boolean }
  | { kind: 'cancelled' };

export interface DiscoveryOptions {
  request?: () => Promise<DiscoveryResponse>;
  wait?: (ms: number) => Promise<void>;
  now?: () => number;
  patienceMs?: number;
  isCancelled?: () => boolean;
  /** The server is migrating the workspace layout; it tells us when to ask again. */
  onMigrating?: () => void;
  /** FLUJO cannot open its folders and keeps trying, so discovery goes on. Somebody who has not signed in is not told why. */
  onFolderProblem?: (problem?: FolderProblem) => void;
  /** An answer failed; discovery keeps trying until `patienceMs` has passed without success. */
  onSlow?: () => void;
}

export function pauseAfterFailure(failures: number): number {
  return Math.min(FIRST_PAUSE_MS * 2 ** Math.max(0, failures - 1), LONGEST_PAUSE_MS);
}

async function readPayload(response: DiscoveryResponse): Promise<{ workspaces?: WorkspaceInfo[]; person?: string; code?: unknown; error?: unknown; problem?: FolderProblem; installMode?: InstallMode } | null> {
  try {
    const payload: unknown = await response.json();
    return payload && typeof payload === 'object' ? payload : null;
  } catch {
    return null;
  }
}

/**
 * The workspace to open when the remembered one is not in the list: the
 * default workspace when this person has it, otherwise the first one listed.
 * `null` when they have none (possible in multi-user mode).
 */
export function fallbackWorkspace(names: ReadonlySet<string>): string | null {
  if (names.has(DEFAULT_WORKSPACE)) return DEFAULT_WORKSPACE;
  for (const name of names) return name;
  return null;
}

function retryAfterMs(response: DiscoveryResponse): number {
  const header = response.headers?.get?.('Retry-After');
  const seconds = header ? Number(header) : Number.NaN;
  return Number.isFinite(seconds) ? Math.max(500, seconds * 1000) : 2000;
}

/** Asks the server which workspaces exist, waiting through slow starts and migrations. */
export async function discoverWorkspaces({
  request = () => fetch('/api/workspaces', { cache: 'no-store' }),
  wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
  now = Date.now,
  patienceMs = DISCOVERY_PATIENCE_MS,
  isCancelled = () => false,
  onMigrating,
  onFolderProblem,
  onSlow,
}: DiscoveryOptions = {}): Promise<DiscoveryOutcome> {
  let failures = 0;
  let failingSince: number | undefined;
  while (!isCancelled()) {
    try {
      const response = await request();
      if (response.status === 401) {
        const denial = await readPayload(response);
        return denial?.code === 'ACCOUNT_SIGN_IN_REQUIRED' ? { kind: 'account-sign-in' } : { kind: 'owner-auth' };
      }
      const payload = await readPayload(response);
      const gone = peopleListGone(response.status, payload);
      if (gone) return { kind: 'people-list-gone', gone };
      if (response.status === 503 && payload?.code === 'SIGN_IN_NOT_SET_UP') return { kind: 'no-sign-in', installMode: payload.installMode };
      if (response.status === 503 && payload?.code === 'OWNER_AUTH_UNAVAILABLE') return { kind: 'owner-file-unusable', installMode: payload.installMode };
      if (response.status === 403 && (payload?.code === 'ONLY_ITS_COMPUTER' || payload?.code === 'ADDRESS_NOT_OPEN')) {
        return { kind: 'not-open-here', itsComputer: payload.code === 'ONLY_ITS_COMPUTER' };
      }
      if (response.status === 503 && (payload?.code === 'WORKSPACE_LAYOUT_PREPARING' || payload?.code === 'WORKSPACE_LAYOUT_UNAVAILABLE')) {
        failures = 0;
        failingSince = undefined;
        if (payload.code === 'WORKSPACE_LAYOUT_PREPARING') onMigrating?.();
        else onFolderProblem?.(payload.problem);
        await wait(retryAfterMs(response));
        continue;
      }
      if (!response.ok || !payload) throw new Error(`Workspace discovery failed (${response.status})`);
      const workspaces = (Array.isArray(payload.workspaces) ? payload.workspaces : [])
        .filter((item) => isValidWorkspaceName(item?.name));
      if (workspaces.length) knownWorkspaces.set(workspaces);
      return { kind: 'ready', names: new Set(workspaces.map(({ name }) => name)), ...(payload.person ? { person: payload.person } : {}) };
    } catch {
      failures += 1;
      failingSince ??= now();
      if (now() - failingSince >= patienceMs) {
        return { kind: 'unavailable' };
      }
      onSlow?.();
      await wait(pauseAfterFailure(failures));
    }
  }
  return { kind: 'cancelled' };
}
