/**
 * Browser side of shared editing in team workspaces (#575): whether
 * multi-user mode is on, who else has the same thing open, and change history.
 *
 * With multi-user mode off the server answers `{ enabled: false }` and the
 * hooks built on this module ask nothing else: no lease, no history request.
 */

export type SharedItemKind = 'flow' | 'model' | 'mcp-server';

// ---------------------------------------------------------------------------
// Multi-user mode (asked once per page load)
// ---------------------------------------------------------------------------

interface Session extends Record<string, unknown> { mode?: string; user?: { id: string } | null }
export interface SessionAnswer { ok: boolean; status: number; body: Session }

let isModeOn: boolean | undefined;
let underWay: Promise<SessionAnswer> | undefined;
let last: { answer: SessionAnswer; at: number } | undefined;

const ask = (): Promise<SessionAnswer> =>
  underWay ??= fetch('/api/accounts/session', { credentials: 'same-origin', cache: 'no-store' })
    .then(async response => ({ ok: response.ok, status: response.status, body: await response.json().catch(() => ({})) as Session }))
    .then(answer => {
      last = { answer, at: Date.now() };
      return answer;
    })
    .finally(() => { underWay = undefined; });

/** Who uses this page. Whoever asks while the question is under way hears the same answer, and also one that is younger than `noOlderThan` (ms). */
export const askForSession = async (noOlderThan = 0): Promise<SessionAnswer> =>
  last && Date.now() - last.at < noOlderThan ? last.answer : ask();

async function readSession(): Promise<Session> {
  const { ok, status, body } = await askForSession();
  if (!ok) throw new Error(`HTTP ${status}`);
  isModeOn = body.mode === 'on';
  return body;
}

/** True while sign-in for several people is on. Asked once per page load; a failed check counts as off and is asked again next time. */
export async function isMultiUserMode(): Promise<boolean> {
  return isModeOn ?? readSession().then(({ mode }) => mode === 'on', () => false);
}

/** Who uses this page, or nobody in particular without sign-in for several people. Fails until that is known. */
export async function signedInPerson(): Promise<string | undefined> {
  const { mode, user } = await readSession();
  if (mode === 'on' && !user) throw new Error('Nobody is signed in.');
  return user?.id;
}

/** Forget the cached answer (tests, and after turning the mode on or off). */
export function resetMultiUserModeCache(): void {
  isModeOn = last = undefined;
}

// ---------------------------------------------------------------------------
// Edit leases
// ---------------------------------------------------------------------------

export interface OtherEditor {
  readonly name: string;
  readonly since: number;
}

export interface EditLeaseAnswer {
  readonly enabled: boolean;
  readonly others: readonly OtherEditor[];
  readonly renewInMs: number;
}

function itemQuery(kind: SharedItemKind, id: string): string {
  return `kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`;
}

function parseLease(body: unknown): EditLeaseAnswer | null {
  if (!body || typeof body !== 'object') return null;
  const value = body as Record<string, unknown>;
  if (value.enabled !== true) return { enabled: false, others: [], renewInMs: 0 };
  const others = Array.isArray(value.others)
    ? value.others.flatMap(other => other && typeof other === 'object'
      && typeof (other as { name?: unknown }).name === 'string'
      ? [{ name: (other as { name: string }).name, since: Number((other as { since?: unknown }).since) || 0 }]
      : [])
    : [];
  return {
    enabled: true,
    others,
    renewInMs: typeof value.renewInMs === 'number' && value.renewInMs >= 5000 ? value.renewInMs : 20_000,
  };
}

/** Open or keep open an editor. `null` when the server could not answer (for example a viewer, who may not edit). */
export async function takeEditLease(kind: SharedItemKind, id: string, signal?: AbortSignal): Promise<EditLeaseAnswer | null> {
  try {
    const response = await fetch('/api/edit-locks', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, id }),
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) return null;
    return parseLease(await response.json());
  } catch {
    return null;
  }
}

/** The editor closed. Uses `keepalive` so it still goes out while the page unloads. */
export function releaseEditLease(kind: SharedItemKind, id: string): void {
  try {
    void fetch(`/api/edit-locks?${itemQuery(kind, id)}`, {
      method: 'DELETE', credentials: 'same-origin', keepalive: true,
    }).catch(() => undefined);
  } catch { /* the lease ends by itself within a minute */ }
}

// ---------------------------------------------------------------------------
// Change history
// ---------------------------------------------------------------------------

export type HistoryAction = 'created' | 'saved' | 'restored' | 'deleted' | 'copied-in';

export interface HistorySummary {
  readonly entryId: string;
  readonly at: number;
  readonly action: HistoryAction;
  readonly actor: { readonly userId: string | null; readonly name: string };
  readonly revision: string | null;
  readonly restoredFrom?: string;
  readonly copiedFrom?: { readonly workspace: string; readonly itemId: string };
}

export interface HistoryEntry extends HistorySummary {
  readonly snapshot: unknown;
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  try {
    const value: unknown = await response.json();
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function errorOf(body: Record<string, unknown>, fallback: string): string {
  return typeof body.error === 'string' && body.error ? body.error : fallback;
}

/** Who changed the item, newest first; `older` asks for the changes before these. `enabled: false` while multi-user mode is off. */
export async function loadHistory(kind: SharedItemKind, id: string, before?: number):
  Promise<{ enabled: boolean; entries: HistorySummary[]; older?: number; error?: string }> {
  const response = await fetch(`/api/history?${itemQuery(kind, id)}${before === undefined ? '' : `&before=${before}`}`, { credentials: 'same-origin', cache: 'no-store' });
  const body = await readJson(response);
  if (!response.ok) return { enabled: true, entries: [], error: errorOf(body, 'Could not read the change history.') };
  if (body.enabled !== true) return { enabled: false, entries: [] };
  return {
    enabled: true,
    entries: Array.isArray(body.entries) ? body.entries as HistorySummary[] : [],
    ...(typeof body.older === 'number' ? { older: body.older } : {}),
  };
}

export async function loadHistoryEntry(kind: SharedItemKind, id: string, entryId: string):
  Promise<{ entry: HistoryEntry | null; error?: string }> {
  const response = await fetch(`/api/history?${itemQuery(kind, id)}&entry=${encodeURIComponent(entryId)}`,
    { credentials: 'same-origin', cache: 'no-store' });
  const body = await readJson(response);
  if (!response.ok || !body.entry) return { entry: null, error: errorOf(body, 'Could not read that version.') };
  return { entry: body.entry as HistoryEntry };
}

export type RestoreAnswer =
  | { readonly ok: true; readonly item: unknown; readonly keyNeeded?: string }
  | { readonly ok: false; readonly error: string; readonly hostAccessRequired?: boolean };

/** Bring back an older version as a new save. */
export async function restoreHistoryEntry(kind: SharedItemKind, id: string, entryId: string): Promise<RestoreAnswer> {
  try {
    const response = await fetch('/api/history', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, id, entryId }),
    });
    const body = await readJson(response);
    if (response.ok) {
      return { ok: true, item: body.item ?? null, ...(typeof body.keyNeeded === 'string' ? { keyNeeded: body.keyNeeded } : {}) };
    }
    return {
      ok: false,
      error: errorOf(body, 'Could not restore that version. Try again.'),
      hostAccessRequired: body.code === 'HOST_ACCESS_REQUIRED',
    };
  } catch {
    return { ok: false, error: 'Could not reach FLUJO. Check that it is still running, then try again.' };
  }
}
