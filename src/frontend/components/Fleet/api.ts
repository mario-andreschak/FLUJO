import { isProblemCode } from '@/shared/problemCodes';
import type { FleetErrorCode, FleetProblem } from '@/shared/types/fleet';
import type { Translator } from '@/frontend/i18n/core';
import { fetchAndKeep } from '@/frontend/utils/fetchAndKeep';
import { readJsonEventStream } from '@/frontend/utils/jsonEventReader';
import { OWNER_ACTION_HEADERS } from '@/frontend/utils/ownerAction';

const id = (value: string) => encodeURIComponent(value);

/** Every route the Fleet page calls (docs/features/fleet.md, "Owner routes the Fleet page calls"). */
export const FLEET_API = {
  overview: '/api/fleet',
  thisMachine: '/api/fleet/this',
  invites: '/api/fleet/invites',
  links: '/api/fleet/links',
  linkPreview: '/api/fleet/links/preview',
  link: (machineId: string) => `/api/fleet/links/${id(machineId)}`,
  machines: '/api/fleet/machines',
  /** One thing for several machines at once. */
  machinesAction: '/api/fleet/machines/actions',
  machineAction: (machineId: string) => `/api/fleet/machines/${id(machineId)}/actions`,
  machineOpen: (machineId: string) => `/api/fleet/machines/${id(machineId)}/open`,
  /** `wake: false` only looks again and leaves a machine that went to sleep alone. */
  machineResources: (machineId: string, { wake }: { wake: boolean }) => `/api/fleet/machines/${id(machineId)}/resources${wake ? '' : '?wake=0'}`,
  machineUse: (machineId: string) => `/api/fleet/machines/${id(machineId)}/use`,
  machineCopy: (machineId: string) => `/api/fleet/machines/${id(machineId)}/copy`,
  /** The same to several machines; answers a line for each as soon as it is done. */
  machinesCopy: '/api/fleet/machines/copy',
  /** What is kept in step on a machine: `GET` reads it, `PATCH FleetKeepInStepChange` changes it. */
  machineInStep: (machineId: string) => `/api/fleet/machines/${id(machineId)}/in-step`,
  copyableSettings: '/api/fleet/copyable-settings',
  /** What linked machines' work changed here: `GET` lists it. */
  changes: '/api/fleet/changes',
  /** One such change: `GET` compares, `POST { action: 'undo' | 'keep' }` settles it. */
  change: (changeId: string) => `/api/fleet/changes/${id(changeId)}`,
  accounts: '/api/fleet/accounts',
  account: (accountId: string) => `/api/fleet/accounts/${id(accountId)}`,
  accountCheck: (accountId: string) => `/api/fleet/accounts/${id(accountId)}/check`,
  modalProfile: '/api/fleet/accounts/modal-profile',
  directory: '/api/fleet/directory',
  directoryOf: (machineId: string) => `/api/fleet/directory?machine=${id(machineId)}`,
  /** How other FLUJOs reach this one: `GET` reads it, `PATCH FleetReachPatch` changes it. */
  reach: '/api/fleet/reach',
  /** Whether this FLUJO introduces its machines to each other: `GET` reads it, `PATCH { enabled }` changes it. */
  introductions: '/api/fleet/introductions',
  /** `POST FleetTeamStartRequest` starts a team on another machine. */
  machineTeams: (machineId: string) => `/api/fleet/machines/${id(machineId)}/teams`,
  /** The AIs a team member can use on a linked machine. */
  teamModels: (machineId: string) => `/api/ultrateam/models?machineId=${id(machineId)}`,
  /** A team in a chat on this machine (in another workspace when given). */
  team: (teamId: string, workspace?: string) => `/api/ultrateam/${id(teamId)}${workspace ? `?workspace=${id(workspace)}` : ''}`,
  /** A team in a chat on another machine: `PATCH { action }` pauses, resumes or stops it there. */
  machineTeam: (machineId: string, teamId: string, workspace?: string) =>
    `/api/fleet/machines/${id(machineId)}/teams/${id(teamId)}${workspace ? `?teamWorkspace=${id(workspace)}` : ''}`,
  /** FACTORY swarms configured on this machine: `POST { fleet, kind, why? }`. */
  factoryFleets: '/api/factory-observatory/fleets',
} as const;

type FailedCall = { ok: false; problem: FleetProblem; status: number };
export type FleetResult<T> = { ok: true; data: T; status: number } | FailedCall;

export type FleetMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE';

export interface FleetRequestInit {
  method?: FleetMethod;
  body?: unknown;
  /** Bounded wait for the whole answer. */
  timeoutMs?: number;
  /** The browser sends it to the end also when the page closes. */
  keepalive?: boolean;
}

/** How long most calls may take; creating a cloud machine waits much longer (its steps arrive as events). */
export const DEFAULT_TIMEOUT_MS = 30_000;

const KNOWN_CODES: Record<FleetErrorCode, true> = {
  PEER_UNREACHABLE: true, PEER_TIMEOUT: true, PEER_REFUSED: true, SIGNATURE_REJECTED: true, NOT_LINKED: true, NOT_USED_HERE: true, LINK_REVOKED: true,
  SCOPE_DENIED: true, INVITE_INVALID: true, INVITE_EXPIRED: true, INVITE_USED: true, CLOCK_SKEW: true, DISK_FULL: true, LOCKED: true, REPLAYED: true,
  VERSION_MISMATCH: true, SELF_LINK: true, ACCOUNT_NOT_LINKED: true, PROVIDER_AUTH_REJECTED: true,
  PROVIDER_PERMISSION: true, PROVIDER_QUOTA: true, PROVIDER_NO_CAPACITY: true, PROVIDER_BALANCE_LOW: true, PROVIDER_UNAVAILABLE: true,
  PROVIDER_REFUSED: true, DOCKER_NOT_RUNNING: true, MACHINE_NOT_FOUND: true, SWARM_NOT_FOUND: true, MACHINE_BOOT_FAILED: true,
  MACHINE_BUSY: true, COPY_PARTIAL: true, LOGIN_NOT_COPYABLE: true, INVALID_REQUEST: true, INTERNAL: true, ROUTE_MISMATCH: true,
  PROGRAM_MISSING: true, APP_PROGRAM_MISSING: true, APP_OFF_THERE: true, KEY_STAYS: true, IMAGE_NOT_PUBLISHED: true, KEY_STORE_LOCKED: true, KEY_SECRET_MISSING: true,
};
const isKnownCode = (code: unknown): code is FleetErrorCode => typeof code === 'string' && Object.hasOwn(KNOWN_CODES, code);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** A problem as the server sent it, or null when the value is not one. */
export function asProblem(value: unknown): FleetProblem | null {
  if (!isRecord(value) || typeof value.message !== 'string' || typeof value.code !== 'string') return null;
  const code = isKnownCode(value.code) ? value.code : 'INTERNAL';
  return {
    code,
    message: value.message,
    at: typeof value.at === 'string' ? value.at : new Date().toISOString(),
    ...(typeof value.detail === 'string' ? { detail: value.detail } : {}),
    ...(typeof value.action === 'string' ? { action: value.action } : {}),
    ...(typeof value.href === 'string' ? { href: value.href } : {}),
    ...(isRecord(value.refusal) && isProblemCode(value.refusal.code) ? { refusal: value.refusal as FleetProblem['refusal'] } : {}),
  };
}

/** A problem this page wrote itself, already in the person's language (the server's problems are translated by code). */
export type PageProblem = FleetProblem & { madeHere: true };

export function isMadeHere(problem: FleetProblem): problem is PageProblem {
  return 'madeHere' in problem && problem.madeHere === true;
}

export function made(code: FleetErrorCode, message: string, extra: Partial<FleetProblem> = {}): PageProblem {
  return { code, message, at: new Date().toISOString(), ...extra, madeHere: true };
}

function timeoutSignal(ms: number): AbortSignal | undefined {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(ms) : undefined;
}

/**
 * The problem for a failed answer: the server's own problem when it sent one, otherwise its words as detail. Fleet
 * routes answer `{ error, problem }`; the machine and account routes answer `{ error: problem }`.
 */
export function problemFromAnswer(status: number, body: unknown, text: string, t: Translator): FleetProblem {
  const sent = isRecord(body) ? asProblem(body.problem) ?? asProblem(body.error) ?? asProblem(body) : null;
  if (sent) return sent;
  const words = isRecord(body) && typeof body.error === 'string' ? body.error
    : isRecord(body) && isRecord(body.error) && typeof body.error.message === 'string' ? body.error.message
      : text.trim().slice(0, 400) || undefined;
  if (status === 404) return made('INTERNAL', t('fleet.problem.missing'), { detail: words, action: t('fleet.problem.missingAction') });
  if (isRecord(body) && (body.code === 'ADMIN_REQUIRED' || body.code === 'COMPUTER_UNKNOWN')) return made('SCOPE_DENIED', t(`problem.${body.code}`));
  if (status === 403) return made('SCOPE_DENIED', t('fleet.problem.ownerOnly'), { detail: words, action: t('fleet.problem.ownerOnlyAction') });
  if (status === 423) return made('INTERNAL', t('fleet.problem.locked'), { detail: words, action: t('fleet.problem.lockedAction') });
  return made('INTERNAL', t('fleet.problem.http', { status }), { detail: words, action: t('fleet.problem.tryAgainAction') });
}

function brokenOff(error: unknown, t: Translator): FailedCall {
  const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
  return {
    ok: false,
    status: 0,
    problem: timedOut
      ? made('PEER_TIMEOUT', t('fleet.problem.timeout'), { action: t('fleet.problem.tryAgainAction') })
      : made('INTERNAL', t('fleet.problem.offline'), { detail: error instanceof Error ? error.message : undefined, action: t('fleet.problem.offlineAction') }),
  };
}

async function call(url: string, init: FleetRequestInit, t: Translator, signal?: AbortSignal): Promise<{ ok: true; response: Response } | FailedCall> {
  const method = init.method ?? 'GET';
  const write = method !== 'GET';
  const body = write ? JSON.stringify(init.body ?? {}) : undefined;
  let response: Response;
  try {
    response = await (init.keepalive ? fetchAndKeep : fetch)(url, {
      method,
      cache: 'no-store',
      headers: write ? OWNER_ACTION_HEADERS : { Accept: 'application/json' },
      body,
      signal,
    });
  } catch (error) {
    return brokenOff(error, t);
  }
  if (response.ok) return { ok: true, response };
  const { answer, text } = await readAnswer(response);
  return { ok: false, status: response.status, problem: problemFromAnswer(response.status, answer, text, t) };
}

async function readAnswer(response: Response): Promise<{ answer: unknown; text: string }> {
  const text = await response.text().catch(() => '');
  try {
    return { answer: text ? JSON.parse(text) : null, text };
  } catch {
    return { answer: null, text };
  }
}

/**
 * Calls one of FLUJO's own fleet routes. Never throws: a failure comes back as the problem to show, with the
 * server's or provider's own words kept in `detail`. Writes carry the owner-action header the routes require.
 */
export async function fleetRequest<T>(url: string, init: FleetRequestInit, t: Translator): Promise<FleetResult<T>> {
  const called = await call(url, init, t, timeoutSignal(init.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  if (!called.ok) return called;
  const { answer } = await readAnswer(called.response);
  return { ok: true, status: called.response.status, data: answer as T };
}

/** For a route that answers in lines, each as soon as it is known. Never throws: answers the problem that ended it early. */
export async function fleetLines<T>(url: string, init: FleetRequestInit, onLine: (line: T) => void, t: Translator): Promise<FleetProblem | undefined> {
  const called = await call(url, init, t);
  if (!called.ok) return called.problem;
  try {
    await readJsonEventStream<T>(called.response, onLine);
    return undefined;
  } catch (error) {
    return brokenOff(error, t).problem;
  }
}
