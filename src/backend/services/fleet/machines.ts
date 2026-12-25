import { randomBytes, randomUUID } from 'node:crypto';
import { createLogger } from '@/utils/logger';
import { tellChangeEverywhere } from '@/utils/workspaceChanges';
import {
  buildFleetInviteLink, FLEET_MACHINE_STORAGES, FLEET_PROVIDERS, fleetActionLimitMs, type FleetCopyRequest, type FleetCopyResultItem,
  type FleetCostHint,
  type FleetCreateMachineRequest, type FleetCreateMachineResult, type FleetCreationState, type FleetCreationStep, type FleetErrorCode,
  type FleetLinkRecord, type FleetMachineAction, type FleetMachineActionResult, type FleetMachineCard, type FleetMachineCreationView,
  type FleetMachineSize, type FleetMachineState, type FleetMachinesInfo, type FleetMachineStorage, type FleetPowerMode, type FleetProblem,
  type FleetProvider, type FleetProviderMachineRef, type FleetToldAction,
} from '@/shared/types/fleet';
import { compareVersions } from '../../../../bin/versions.mjs';
import { openAccount, readAccountSoon } from './accounts';
import { DEFAULT_IDLE_MINUTES } from './activity';
import { base32 } from './encoding';
import { FleetError, fleetProblem, isFleetError, problemFrom } from './errors';
import { recordFleetEvent } from './events';
import { isValidCard } from './identity';
import { JOIN_TTL_MINUTES, newInviteCode } from './invites';
import { getLink, linkWithInvite, unlink, updateLink } from './links';
import { readFleetFile, updateFleetFile } from './machineFiles';
import { adapterFor, allSizes } from './providers';
import { flujoVersion, imageVersion, officialImage } from './providers/image';
import { waitFor } from './providers/request';
import type { FleetProviderAdapter, ProviderAccount, ProviderChange, ProviderJournal, ProviderRuntime, ProviderStatus } from './providers/types';
import { openFleetSecret, sealFleetSecret } from './sealing';

/**
 * Cloud machines (#1885): making a FLUJO on Docker, Modal, RunPod or Fly, linking it, and waking, sleeping,
 * resizing and deleting it later.
 *
 * Creating one: a join code is made here and handed to the new machine as `FLUJO_FLEET_JOIN` (with
 * `FLUJO_FLEET_JOIN_EXPIRES_AT`), the provider makes the machine, this FLUJO waits (bounded per provider) until the
 * machine's card answers, then links with `flujo-fleet:1:<{address, machineId, code}>` and copies what the person
 * chose. Every provider call is written to `<data>/fleet/machines-journal.json` before it is made; a creation call
 * whose outcome is unknown is never repeated. After a restart, unfinished creations continue when the provider still
 * has the finished machine and the join code is still valid; otherwise what was made is removed. A creation that
 * cannot be checked or removed yet, because the provider cannot be reached, is tried again on every power sweep until
 * it can.
 */

const log = createLogger('backend/services/fleet/machines');

const JOURNAL = 'machines-journal.json';
const RESUME_MARGIN_MS = 2 * 60_000;
const KEEP_FINISHED_MS = 7 * 24 * 60 * 60_000;
const KEEP_FINISHED_COUNT = 50;
const STATUS_FRESH_MS = 30_000;
const AWAKE_FRESH_MS = 60_000;
const STATUS_CHECK_MS = 20_000;
const NO_FLEET_GRACE_MS = 90_000;
const JOIN_WAIT_MS = 3 * 60_000;
const JOIN_RETRY_MS = 5_000;
const COPY_WAIT_MS = 3 * 60_000;
const COPY_RETRY_MS = 2_000;
const CARD_PATH = '/api/fleet/protocol/card';

const PROVIDER_NAMES: Record<FleetProvider, string> = { docker: 'Docker', modal: 'Modal', runpod: 'RunPod', fly: 'Fly.io' };

/** The machine's name as the person gave it here, otherwise as the machine calls itself. */
export function machineName(link: FleetLinkRecord): string {
  return link.localName || link.card.name || link.machineId;
}

interface JournalCall { key: string; state: 'pending' | 'done'; at: string }

interface CreationRecord {
  creationId: string;
  machineKey: string;
  provider: FleetProvider;
  accountId: string;
  name: string;
  size: FleetMachineSize;
  region?: string;
  power: FleetPowerMode;
  idleMinutes: number;
  copy?: FleetCopyRequest;
  storage?: FleetMachineStorage;
  image?: string;
  state: FleetCreationState;
  step: FleetCreationStep;
  sealedJoin: string;
  joinExpiresAt: string;
  sealedSeal: string;
  /** Provider-side names made so far, for cleanup. */
  resources: Record<string, string>;
  calls: JournalCall[];
  ref?: FleetProviderMachineRef;
  address?: string;
  machineId?: string;
  problem?: FleetProblem;
  /** While `cleaning-up`: why the machine is removed. `problem` adds what keeps the removal waiting. */
  reason?: FleetProblem;
  /** The person removed this creation from the Fleet page after it stopped; the record stays until it is pruned. */
  dismissedAt?: string;
  startedAt: string;
  updatedAt: string;
}

interface ManagedRecord {
  machineId: string;
  machineKey: string;
  /** The machine's own sealing secret, needed again when Modal starts a new sandbox or RunPod a new pod. */
  sealedSeal: string;
  createdAt: string;
  /** An action that was running when FLUJO stopped. */
  pending?: { action: FleetMachineAction['action']; calls: JournalCall[]; startedAt: string };
  /** When it was put to sleep; cleared when it is started again. An always-on machine asleep with this stays asleep. */
  sleptAt?: string;
}

interface JournalFile {
  version: 1;
  creations: CreationRecord[];
  machines: ManagedRecord[];
}

function checkJournal(value: unknown): JournalFile | null {
  if (!value || typeof value !== 'object') return null;
  const file = value as Partial<JournalFile>;
  if (file.version !== 1 || !Array.isArray(file.creations) || !Array.isArray(file.machines)) return null;
  return file as JournalFile;
}

const emptyJournal = (): JournalFile => ({ version: 1, creations: [], machines: [] });

function readJournal(): Promise<JournalFile> {
  return readFleetFile(JOURNAL, checkJournal, emptyJournal);
}

function prune(creations: CreationRecord[]): CreationRecord[] {
  const now = Date.now();
  const finished = creations.filter((record) => record.state !== 'running' && record.state !== 'cleaning-up')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const keep = new Set(finished.filter((record) => now - Date.parse(record.updatedAt) < KEEP_FINISHED_MS).slice(0, KEEP_FINISHED_COUNT));
  return creations.filter((record) => record.state === 'running' || record.state === 'cleaning-up' || keep.has(record));
}

async function changeJournal<R>(change: (file: JournalFile) => { value: JournalFile; result: R }): Promise<R> {
  let changed = false;
  const result = await updateFleetFile(JOURNAL, checkJournal, emptyJournal, (file) => {
    const next = change(file);
    changed = next.value !== file;
    return next;
  });
  if (changed) tellChangeEverywhere('fleet');
  return result;
}

async function changeCreation(creationId: string, change: (record: CreationRecord) => CreationRecord): Promise<CreationRecord> {
  return changeJournal((file) => {
    const current = file.creations.find((record) => record.creationId === creationId);
    if (!current) throw FleetError.of('INTERNAL', 'The record of this machine being made is gone.');
    const next = { ...change(current), updatedAt: new Date().toISOString() };
    return { value: { ...file, creations: prune(file.creations.map((record) => (record.creationId === creationId ? next : record))) }, result: next };
  });
}

async function changeManaged(machineId: string, change: (record: ManagedRecord | undefined) => ManagedRecord | undefined): Promise<void> {
  await changeJournal((file) => {
    const current = file.machines.find((record) => record.machineId === machineId);
    const next = change(current);
    if (next === current) return { value: file, result: undefined };
    const others = file.machines.filter((record) => record.machineId !== machineId);
    return { value: { ...file, machines: next ? [...others, next] : others }, result: undefined };
  });
}

/** Calls that may be sent twice without harm. Any other call still marked pending is never sent again. */
const REPEATABLE_CALL = /^(delete|stop|start|restart|open)-/;

function noteCall(calls: JournalCall[], key: string, state: JournalCall['state']): JournalCall[] {
  const at = new Date().toISOString();
  if (state === 'pending') {
    if (!REPEATABLE_CALL.test(key) && calls.some((call) => call.key === key && call.state === 'pending')) {
      throw FleetError.of('INTERNAL', 'A provider call whose outcome is unknown would be repeated; it was stopped.', {
        detail: key, action: 'Check the provider\'s console for a half-made machine and delete it there if needed.',
      });
    }
    return [...calls.filter((call) => call.key !== key), { key, state, at }];
  }
  return calls.map((call) => (call.key === key ? { ...call, state, at } : call));
}

function creationJournal(creationId: string, step: () => FleetCreationStep): ProviderJournal {
  return {
    before: async (key) => { await changeCreation(creationId, (record) => ({ ...record, calls: noteCall(record.calls, key, 'pending') })); },
    after: async (key, resources) => {
      await changeCreation(creationId, (record) => ({ ...record, calls: noteCall(record.calls, key, 'done'), resources: { ...record.resources, ...resources } }));
    },
    progress: (text) => { recordFleetEvent({ kind: 'machine.step', creationId, step: step(), text }); },
  };
}

function actionJournal(machineId: string, action: FleetMachineAction['action']): ProviderJournal {
  const change = (key: string, state: JournalCall['state']) => changeManaged(machineId, (record) => record && ({
    ...record,
    pending: { action, startedAt: record.pending?.startedAt ?? new Date().toISOString(), calls: noteCall(record.pending?.calls ?? [], key, state) },
  }));
  return {
    before: (key) => change(key, 'pending'),
    after: (key) => change(key, 'done'),
    progress: (text) => { recordFleetEvent({ kind: 'machine.state', machineId, text }); },
  };
}

// ---------- Requests ----------

function newMachineKey(): string {
  return base32(randomBytes(7)).slice(0, 10);
}

function inRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

export function cleanSize(value: unknown): FleetMachineSize {
  const size = value && typeof value === 'object' ? value as Partial<FleetMachineSize> : {};
  if (!inRange(size.cpus, 0.25, 64) || !inRange(size.memoryGb, 0.5, 512) || !inRange(size.diskGb, 5, 2000)) {
    throw FleetError.of('INVALID_REQUEST', 'Pick a size: CPUs (up to 64), memory in GB (at least 0.5) and disk in GB (at least 5).');
  }
  if (size.gpu !== undefined && (typeof size.gpu !== 'string' || size.gpu.length > 80)) throw FleetError.of('INVALID_REQUEST', 'The GPU type is not valid.');
  return { cpus: size.cpus, memoryGb: size.memoryGb, diskGb: Math.round(size.diskGb), ...(size.gpu ? { gpu: size.gpu } : {}) };
}

function cleanIdle(value: unknown): number {
  if (value === undefined) return DEFAULT_IDLE_MINUTES;
  if (!inRange(value, 5, 24 * 60)) throw FleetError.of('INVALID_REQUEST', 'Sleep after 5 minutes to 24 hours without use.');
  return Math.round(value);
}

function cleanPower(value: unknown): FleetPowerMode {
  if (value !== 'always-on' && value !== 'sleep-when-idle') throw FleetError.of('INVALID_REQUEST', 'Pick "always on" or "sleep when idle".');
  return value;
}

export function cleanCreateRequest(value: unknown): Omit<CreationRecord, 'creationId' | 'machineKey' | 'state' | 'step' | 'sealedJoin' | 'joinExpiresAt' | 'sealedSeal' | 'resources' | 'calls' | 'startedAt' | 'updatedAt'> {
  if (!value || typeof value !== 'object') throw FleetError.of('INVALID_REQUEST', 'Send the provider, account, name, size and power mode.');
  const request = value as Partial<FleetCreateMachineRequest>;
  if (typeof request.provider !== 'string' || !(FLEET_PROVIDERS as readonly string[]).includes(request.provider)) {
    throw FleetError.of('INVALID_REQUEST', 'Pick Docker, Modal, RunPod or Fly.io.');
  }
  if (typeof request.accountId !== 'string' || !request.accountId) throw FleetError.of('INVALID_REQUEST', 'Pick a connected account.');
  const name = typeof request.name === 'string' ? request.name.trim() : '';
  if (!name || name.length > 60) throw FleetError.of('INVALID_REQUEST', 'Give the machine a name of up to 60 characters.');
  const size = cleanSize(request.size);
  if (size.gpu && (request.provider === 'docker' || request.provider === 'fly')) {
    throw FleetError.of('INVALID_REQUEST', `${PROVIDER_NAMES[request.provider]} machines are made without a GPU here; pick Modal or RunPod for one.`);
  }
  const region = typeof request.region === 'string' && request.region.trim() ? request.region.trim() : undefined;
  if (region && !/^[A-Za-z0-9_,-]{1,60}$/.test(region)) throw FleetError.of('INVALID_REQUEST', 'The region is not valid.');
  let copy: FleetCopyRequest | undefined;
  if (request.copy !== undefined) {
    if (!request.copy || !Array.isArray(request.copy.items) || request.copy.items.length > 500 || typeof request.copy.withSecrets !== 'boolean') {
      throw FleetError.of('INVALID_REQUEST', 'The items to copy are not valid.');
    }
    copy = {
      items: request.copy.items, withSecrets: request.copy.withSecrets,
      ...(request.copy.withMemories === false ? { withMemories: false } : {}),
    };
  }
  if (request.storage !== undefined && !(FLEET_MACHINE_STORAGES as readonly unknown[]).includes(request.storage)) {
    throw FleetError.of('INVALID_REQUEST', 'Keep the data on the machine\'s own disk or on a network volume.');
  }
  return {
    provider: request.provider, accountId: request.accountId, name, size, ...(region ? { region } : {}),
    power: cleanPower(request.power), idleMinutes: cleanIdle(request.idleMinutes), ...(copy && copy.items.length > 0 ? { copy } : {}),
    ...(request.storage ? { storage: request.storage } : {}),
  };
}

// ---------- Waiting for a machine to answer ----------

/** The machine's card as `GET /api/fleet/protocol/card` serves it (`SignedFleetMachineCard`), when its own key signed it. */
function cardFrom(value: unknown): FleetMachineCard | null {
  if (!value || typeof value !== 'object') return null;
  const signed = value as { card?: unknown; signature?: unknown };
  return isValidCard(signed.card, signed.signature) ? signed.card : null;
}

/**
 * A machine whose FLUJO answers without Fleet: which side is older, and the next step for that case. `image` is what
 * the machine was started from; `linked` says whether it is already in the fleet. "Update to <version>" shows only for a
 * machine older than this FLUJO, so a linked machine on the same version is made again instead.
 */
export async function withoutFleetProblem(image: string | undefined, linked: boolean, detail: string): Promise<FleetError> {
  const own = await flujoVersion().catch(() => undefined);
  const theirs = image ? imageVersion(image) : undefined;
  const thenDo = linked ? 'then delete the machine on the page Machines and make it again' : 'then make the machine again';
  const builtHere = 'set FLUJO_FLEET_IMAGE to an image built from this FLUJO (the Dockerfile in FLUJO\'s folder)';
  if (!own || !theirs) {
    return FleetError.of('VERSION_MISMATCH', `The machine runs an image of FLUJO that cannot work with other machines${image ? ` (${image})` : ''}.`, {
      detail, action: `Use an image of FLUJO ${own ?? '3.51.0 or newer'}: ${builtHere}, ${thenDo}.`,
    });
  }
  const order = compareVersions(theirs, own);
  if (order < 0) {
    return FleetError.of('VERSION_MISMATCH', `The machine runs FLUJO ${theirs}, which is older than this FLUJO (${own}) and cannot work with it.`, {
      detail,
      action: linked
        ? `On the page Machines, open the machine and press "Update to ${own}".`
        : `FLUJO_FLEET_IMAGE names an older FLUJO. Remove it, or point it to an image of FLUJO ${own}, ${thenDo}.`,
    });
  }
  if (order === 0) {
    return FleetError.of('VERSION_MISMATCH', `The published image of FLUJO ${own} cannot work with other machines: this FLUJO is a development build that is newer than that image.`, {
      detail, action: `Use the next released FLUJO, or ${builtHere}, ${thenDo}.`,
    });
  }
  return FleetError.of('VERSION_MISMATCH', `The machine runs FLUJO ${theirs}, which is newer than this FLUJO (${own}), and does not answer it.`, {
    detail, action: `Update FLUJO here to ${theirs} or newer, then try again.`,
  });
}

/**
 * Whether an answer on the card path comes from a FLUJO without Fleet. A FLUJO answers an unknown route with a page;
 * RunPod's proxy answers an empty 404 until the machine serves its port, which only means it is still starting.
 */
export function answersWithoutFleet(status: number, body: string): boolean {
  return (status === 404 || status === 405) && body.trim().length > 0;
}

/** The last lines the machine wrote, for the detail of a problem; reading them never adds a failure of its own. */
async function outputTail(logs: (() => Promise<string[]>) | undefined): Promise<string> {
  if (!logs) return '';
  return logs().then(
    (lines) => (lines.length ? `Its last output:\n${lines.slice(-15).join('\n')}` : ''),
    (error: unknown) => `(its output could not be read: ${problemFrom(error).message})`,
  );
}

const LINK_AGAIN: ReadonlySet<string> = new Set(['INVITE_INVALID', 'PEER_UNREACHABLE']);

/**
 * A new machine serves its card before its Fleet start has opened the join code it was given, and its provider's proxy
 * can stop serving it for a moment while it starts, so the first link can find no invite or nobody. Linking is tried
 * again until the code had time to open; the last refusal counts, with the machine's last output to say why.
 */
export async function linkNewMachine(request: Parameters<typeof linkWithInvite>[0], joinExpiresAt: string, signal: AbortSignal, logs?: () => Promise<string[]>): Promise<FleetLinkRecord> {
  const deadline = Math.min(Date.now() + JOIN_WAIT_MS, Date.parse(joinExpiresAt) - 60_000);
  for (;;) {
    try {
      return await linkWithInvite(request);
    } catch (error) {
      const problem = problemFrom(error);
      if (LINK_AGAIN.has(problem.code) && Date.now() + JOIN_RETRY_MS <= deadline) {
        await waitFor(JOIN_RETRY_MS, signal);
        continue;
      }
      const tail = await outputTail(logs);
      const detail = [problem.detail, tail].filter(Boolean).join('\n');
      if (problem.code === 'INVITE_INVALID') {
        throw FleetError.of('MACHINE_BOOT_FAILED', 'The new machine never accepted the join code it was started with.', {
          detail: [problem.message, detail].filter(Boolean).join('\n'),
          action: 'Make the machine again. If it fails again, update FLUJO here or pick another region.',
        });
      }
      if (!tail) throw error;
      throw new FleetError({ ...problem, detail });
    }
  }
}

/**
 * Polls `<address>/api/fleet/protocol/card` until the machine answers with its signed card, bounded by `timeoutMs`.
 * With `machineId` (waking, restarting or resizing a machine that is already linked) only that machine's card counts.
 * `image` is what the machine was started from, for the advice when it answers without Fleet.
 */
export async function waitForCard(address: string, timeoutMs: number, options: {
  signal?: AbortSignal; onWaiting?: (minutes: number) => void; logs?: () => Promise<string[]>; machineId?: string; image?: string;
} = {}): Promise<FleetMachineCard> {
  const started = Date.now();
  let firstAnswerAt: number | undefined;
  let lastWords = '';
  let lastMinute = 0;
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await fetch(`${address.replace(/\/$/, '')}${CARD_PATH}`, {
        headers: { accept: 'application/json' }, redirect: 'follow',
        signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
      });
      const text = await response.text().catch(() => '');
      if (response.ok) {
        let parsed: unknown;
        try { parsed = JSON.parse(text); } catch { parsed = undefined; }
        const card = cardFrom(parsed);
        if (card && (!options.machineId || card.machineId === options.machineId)) return card;
        lastWords = card
          ? `The address answers as another machine (${card.machineId}, not ${options.machineId}).`
          : `The answer was not a machine card signed by its own key: ${text.slice(0, 200)}`;
      } else {
        lastWords = `HTTP ${response.status} ${text.replace(/\s+/g, ' ').slice(0, 200)}`;
      }
      if (answersWithoutFleet(response.status, text)) firstAnswerAt ??= Date.now();
      if (firstAnswerAt && Date.now() - firstAnswerAt > NO_FLEET_GRACE_MS) {
        throw await withoutFleetProblem(options.image, Boolean(options.machineId), lastWords);
      }
    } catch (error) {
      if (isFleetError(error)) throw error;
      if (options.signal?.aborted) throw error;
      lastWords = error instanceof Error ? `${error.message}${error.cause instanceof Error ? ` (${error.cause.message})` : ''}` : String(error);
    }
    const elapsed = Date.now() - started;
    if (elapsed > timeoutMs) {
      const tail = await outputTail(options.logs);
      throw FleetError.of('MACHINE_BOOT_FAILED', `The machine did not answer within ${Math.round(timeoutMs / 60_000)} minutes.`, {
        detail: [lastWords, tail].filter(Boolean).join('\n'),
        action: 'Try again. If it happens again, pick a bigger size or another region.',
      });
    }
    const minute = Math.floor(elapsed / 60_000);
    if (minute > lastMinute) { lastMinute = minute; options.onWaiting?.(minute); }
    await waitFor(Math.min(10_000, 2_000 + attempt * 1_000), options.signal);
  }
}

// ---------- Copying chosen items (copy.ts, #1887) ----------

/**
 * Copies the chosen items to a new machine. Its provider's proxy can stop serving it for a moment right after the link
 * (RunPod's answered 404 there), so items that never reached it are sent again until `until`, as the link is; any other
 * refusal counts at once. copy.ts reaches machines through `fleetFetch`, which wakes machines through this module, so
 * it is loaded when used.
 */
export async function copyToNewMachine(copy: FleetCopyRequest, machineId: string, until: number, signal: AbortSignal): Promise<FleetProblem | undefined> {
  const { copyToMachine } = await import('./copy');
  const refused: FleetCopyResultItem[] = [];
  let total: number | undefined;
  let request = copy;
  for (;;) {
    const again = Date.now() + COPY_RETRY_MS <= until;
    let results: FleetCopyResultItem[];
    try {
      results = (await copyToMachine(machineId, request)).results;
    } catch (error) {
      const problem = problemFrom(error);
      if (problem.code === 'PEER_UNREACHABLE' && again) {
        await waitFor(COPY_RETRY_MS, signal);
        continue;
      }
      return fleetProblem('COPY_PARTIAL', 'The machine is ready, but copying the chosen items failed.', { detail: `${problem.message} ${problem.detail ?? ''}`.trim(), action: 'Copy them again from the machine\'s page.' });
    }
    total ??= results.length;
    const unreached = results.filter((item) => !item.ok && item.problem?.code === 'PEER_UNREACHABLE');
    refused.push(...results.filter((item) => !item.ok && item.problem?.code !== 'PEER_UNREACHABLE'));
    if (unreached.length > 0 && again) {
      request = { ...request, items: unreached.map((item) => item.item) };
      await waitFor(COPY_RETRY_MS, signal);
      continue;
    }
    const failed = [...refused, ...unreached];
    if (failed.length === 0) return undefined;
    return fleetProblem('COPY_PARTIAL', `${failed.length} of ${total} items were not copied.`, {
      detail: failed.map((item) => `${item.item.kind} ${item.item.id}: ${item.problem?.message ?? 'not copied'}`).join('\n'),
      action: 'Open the machine and copy the missing items again.',
    });
  }
}

// ---------- Creating ----------

const runState = globalThis as typeof globalThis & {
  __flujoFleetCreations?: Map<string, Promise<void>>;
  __flujoFleetMachineLocks?: Map<string, Promise<unknown>>;
  __flujoFleetPower?: Map<string, PowerEntry>;
  __flujoFleetWaitingTold?: Map<string, string>;
  __flujoFleetActionsResumed?: boolean;
  __flujoFleetProcessStartedAt?: number;
};
const processStartedAt = (runState.__flujoFleetProcessStartedAt ??= Date.now());
const runningCreations = (runState.__flujoFleetCreations ??= new Map());
/** Creations that could not be checked or removed yet, with the last problem told about each. */
const waitingTold = (runState.__flujoFleetWaitingTold ??= new Map());

/** Failures that pass (the network, the provider's API or Docker comes back, the account is connected again), so the call is tried again. */
const PASSING: ReadonlySet<FleetErrorCode> = new Set<FleetErrorCode>([
  'PROVIDER_UNAVAILABLE', 'DOCKER_NOT_RUNNING', 'PEER_TIMEOUT', 'PEER_UNREACHABLE', 'PROVIDER_QUOTA', 'PROVIDER_NO_CAPACITY', 'ACCOUNT_NOT_LINKED',
]);

function stepEvent(record: Pick<CreationRecord, 'creationId'>, step: FleetCreationStep, text: string, extra: { problem?: FleetProblem; machineId?: string } = {}): void {
  recordFleetEvent({ kind: 'machine.step', creationId: record.creationId, step, text, ...extra });
}

function specFor(record: CreationRecord, image: string, join: string, seal: string) {
  return {
    machineKey: record.machineKey, name: record.name, size: record.size, region: record.region, power: record.power, idleMinutes: record.idleMinutes,
    ...(record.storage ? { storage: record.storage } : {}),
    image,
    env: { FLUJO_FLEET_JOIN: join, FLUJO_FLEET_JOIN_EXPIRES_AT: record.joinExpiresAt, FLUJO_FLEET_NAME: record.name },
    secrets: { FLUJO_FLEET_SEAL_SECRET: seal },
  };
}

/**
 * Removes what a failed creation made. Answers whether that is settled: removed, or refused for good (`failed`, naming
 * the parts left). When the provider cannot be reached at the moment it answers false and the creation stays
 * `cleaning-up`, so the power sweep tries again every minute; its problem is told once per new reason.
 */
async function cleanUpCreation(record: CreationRecord, account: ProviderAccount | null, reason: FleetProblem): Promise<boolean> {
  const again = record.state === 'cleaning-up';
  const current = await changeCreation(record.creationId, (value) => ({ ...value, state: 'cleaning-up', reason, ...(again ? {} : { problem: reason }) }));
  if (!again) stepEvent(current, current.step, 'Removing what was made so far.', { problem: reason });
  const provider = PROVIDER_NAMES[current.provider];
  const parts = { ...current.resources, ...current.ref?.resources };
  try {
    const opened = account ?? await openAccount(current.accountId);
    const adapter = adapterFor(current.provider);
    const signal = AbortSignal.timeout(15 * 60_000);
    await adapter.cleanup(opened, current.machineKey, parts, { signal, journal: creationJournal(current.creationId, () => current.step) });
    await changeCreation(current.creationId, (value) => ({ ...value, state: 'cleaned-up', problem: reason, reason: undefined }));
    waitingTold.delete(current.creationId);
    stepEvent(current, current.step, `"${current.name}" was not made; nothing is left at ${provider}.`, { problem: reason });
    return true;
  } catch (cleanupError) {
    const words = problemFrom(cleanupError);
    const left = Object.entries(parts).map(([kind, id]) => `${kind}: ${id}`).join(', ') || `anything named flujo-…-${current.machineKey}`;
    const detail = [reason.detail, `Removing what was made failed: ${words.message} ${words.detail ?? ''}`.trim()].filter(Boolean).join('\n');
    if (PASSING.has(words.code)) {
      const told = `removal: ${words.message}`;
      if (waitingTold.get(current.creationId) === told) return false;
      waitingTold.set(current.creationId, told);
      const waiting: FleetProblem = { ...reason, detail, action: `FLUJO tries again every minute until it is removed. To stop the cost sooner, delete these at ${provider}: ${left}.` };
      await changeCreation(current.creationId, (value) => ({ ...value, problem: waiting }));
      stepEvent(current, current.step, `Removing what was made of "${current.name}" failed for now; FLUJO tries again every minute.`, { problem: waiting });
      return false;
    }
    const finalProblem: FleetProblem = { ...reason, detail, action: `Delete these at ${provider} so they cost nothing: ${left}.` };
    await changeCreation(current.creationId, (value) => ({ ...value, state: 'failed', problem: finalProblem, reason: undefined }));
    waitingTold.delete(current.creationId);
    stepEvent(current, current.step, `"${current.name}" was not made, and parts of it may still exist at ${provider}.`, { problem: finalProblem });
    return true;
  }
}

async function runCreation(creationId: string, resumed: { ref: FleetProviderMachineRef; address: string } | null = null): Promise<void> {
  let record = (await readJournal()).creations.find((value) => value.creationId === creationId);
  if (!record) return;
  let account: ProviderAccount | null = null;
  const signal = AbortSignal.timeout(30 * 60_000);
  const setStep = async (step: FleetCreationStep, text: string, change: Partial<CreationRecord> = {}) => {
    record = await changeCreation(creationId, (value) => ({ ...value, ...change, step }));
    stepEvent(record, step, text);
  };
  try {
    account = await openAccount(record.accountId);
    const adapter = adapterFor(record.provider);
    const join = await openFleetSecret(record.sealedJoin);
    let ref = resumed?.ref ?? record.ref;
    let address = resumed?.address ?? record.address;
    if (!ref || !address) {
      const image = record.image ?? await officialImage(signal);
      await setStep('create', `Asking ${PROVIDER_NAMES[record.provider]} for the machine.`, { image });
      const seal = await openFleetSecret(record.sealedSeal);
      const made = await adapter.create(account, specFor(record, image, join, seal), { signal, journal: creationJournal(creationId, () => record?.step ?? 'create') });
      ref = made.ref;
      address = made.address;
      record = await changeCreation(creationId, (value) => ({ ...value, ref: made.ref, address: made.address, resources: { ...value.resources, ...made.ref.resources } }));
    }
    if (!record.machineId) {
      await setStep('boot', 'Waiting for FLUJO to start on the new machine (the first start takes a few minutes).', { ref, address });
      const bootRef = ref;
      const machineOutput = () => adapter.logs(account as ProviderAccount, bootRef, 40, { signal: AbortSignal.timeout(20_000) });
      const card = await waitForCard(address, Math.min(adapter.bootTimeoutMs, Date.parse(record.joinExpiresAt) - Date.now() - 60_000), {
        signal,
        image: record.image ?? ref.image,
        onWaiting: (minutes) => stepEvent({ creationId }, 'boot', `Still starting (${minutes} min).`),
        logs: machineOutput,
      });
      await setStep('link', 'Linking the new machine to this FLUJO.');
      const managed: FleetProviderMachineRef = { ...ref, url: address };
      const link = await linkNewMachine({ invite: buildFleetInviteLink({ address, machineId: card.machineId, code: join }), name: record.name, managed }, record.joinExpiresAt, signal, machineOutput);
      await changeManaged(link.machineId, () => ({ machineId: link.machineId, machineKey: record?.machineKey ?? '', sealedSeal: record?.sealedSeal ?? '', createdAt: new Date().toISOString() }));
      record = await changeCreation(creationId, (value) => ({ ...value, machineId: link.machineId }));
      recordFleetEvent({ kind: 'machine.created', machineId: link.machineId, text: `"${record.name}" was made on ${PROVIDER_NAMES[record.provider]} and connected.` });
      powerEntry(link.machineId).state = 'online';
      powerEntry(link.machineId).stateAt = Date.now();
    }
    let copyProblem: FleetProblem | undefined;
    if (record.copy && record.machineId) {
      await setStep('copy', 'Copying the chosen items to the new machine.');
      copyProblem = await copyToNewMachine(record.copy, record.machineId, Date.now() + COPY_WAIT_MS, signal);
      if (copyProblem) stepEvent(record, 'copy', copyProblem.message, { problem: copyProblem, machineId: record.machineId });
    }
    record = await changeCreation(creationId, (value) => ({ ...value, state: 'done', step: 'done', ...(copyProblem ? { problem: copyProblem } : {}) }));
    stepEvent(record, 'done', `"${record.name}" is ready.`, { machineId: record.machineId });
  } catch (error) {
    const problem = problemFrom(error, 'PROVIDER_REFUSED');
    const current = record;
    if (current.machineId) {
      await changeCreation(creationId, (value) => ({ ...value, state: 'done', step: 'done', problem }));
      stepEvent(current, 'done', `"${current.name}" is connected, but the last step failed.`, { problem, machineId: current.machineId });
      return;
    }
    stepEvent(current, current.step, problem.message, { problem });
    const latest = (await readJournal()).creations.find((value) => value.creationId === creationId) ?? current;
    if (latest.calls.length === 0 && !latest.ref) {
      await changeCreation(creationId, (value) => ({ ...value, state: 'cleaned-up', problem }));
      stepEvent(current, current.step, `"${current.name}" was not made; nothing was asked of ${PROVIDER_NAMES[current.provider]}.`, { problem });
      return;
    }
    await cleanUpCreation(latest, account, problem);
  }
}

function startRun(creationId: string, accountId: string, resumed: { ref: FleetProviderMachineRef; address: string } | null = null): void {
  if (runningCreations.has(creationId)) return;
  const run = runCreation(creationId, resumed)
    .catch((error: unknown) => { recordFleetEvent({ kind: 'problem', creationId, text: 'Making the machine stopped unexpectedly.', problem: problemFrom(error) }); })
    .finally(() => {
      runningCreations.delete(creationId);
      readAccountSoon(accountId);
    });
  runningCreations.set(creationId, run);
}

/**
 * Starts making a cloud machine and answers at once; progress arrives as `machine.step` events. A FLUJO version
 * without a published image is refused here (`IMAGE_NOT_PUBLISHED`), before anything is asked of the provider.
 */
export async function createCloudMachine(request: FleetCreateMachineRequest): Promise<FleetCreateMachineResult> {
  const clean = cleanCreateRequest(request);
  const account = await openAccount(clean.accountId);
  if (account.provider !== clean.provider) {
    throw FleetError.of('INVALID_REQUEST', `That account belongs to ${PROVIDER_NAMES[account.provider]}, not ${PROVIDER_NAMES[clean.provider]}.`);
  }
  const image = await officialImage();
  const now = new Date();
  const record: CreationRecord = {
    ...clean,
    image,
    creationId: `create_${randomUUID()}`,
    machineKey: newMachineKey(),
    state: 'running',
    step: 'prepare',
    sealedJoin: await sealFleetSecret(newInviteCode()),
    joinExpiresAt: new Date(now.getTime() + JOIN_TTL_MINUTES * 60_000).toISOString(),
    sealedSeal: await sealFleetSecret(randomBytes(32).toString('base64url')),
    resources: {},
    calls: [],
    startedAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
  await changeJournal((file) => ({ value: { ...file, creations: prune([...file.creations, record]) }, result: undefined }));
  stepEvent(record, 'prepare', `Getting ready to make "${record.name}" on ${PROVIDER_NAMES[record.provider]}.`);
  startRun(record.creationId, record.accountId);
  return { creationId: record.creationId };
}

function creationView(record: CreationRecord): FleetMachineCreationView {
  return {
    creationId: record.creationId, provider: record.provider, accountId: record.accountId, name: record.name,
    state: record.state, step: record.step,
    ...(record.machineId ? { machineId: record.machineId } : {}),
    ...(record.address ? { address: record.address } : {}),
    ...(record.problem ? { problem: record.problem } : {}),
    startedAt: record.startedAt, updatedAt: record.updatedAt,
  };
}

export async function listCreations(): Promise<FleetMachineCreationView[]> {
  const journal = await readJournal();
  return journal.creations.filter((record) => !record.dismissedAt).map(creationView).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

/**
 * Takes a creation that stopped off the Fleet page for good. One still being made is refused; one whose removal at the
 * provider is still being tried again keeps being tried, out of sight. A creation that is already gone counts as removed.
 */
export async function dismissCreation(creationId: string): Promise<void> {
  await changeJournal((file) => {
    const current = file.creations.find((record) => record.creationId === creationId);
    if (!current || current.dismissedAt) return { value: file, result: undefined };
    if (current.state === 'running') {
      throw FleetError.of('MACHINE_BUSY', `"${current.name}" is still being made.`, { action: 'Wait until it is ready or has failed, then remove it.' });
    }
    const dismissed: CreationRecord = { ...current, dismissedAt: new Date().toISOString() };
    return { value: { ...file, creations: file.creations.map((record) => (record === current ? dismissed : record)) }, result: undefined };
  });
}

export async function machinesInfo(): Promise<FleetMachinesInfo> {
  return { creations: await listCreations(), sizes: allSizes() };
}

/** What is not connected yet and still being made, or being cleaned up. */
export async function unfinishedCreations(): Promise<Array<Pick<CreationRecord, 'accountId' | 'name' | 'machineKey' | 'resources'>>> {
  const { creations } = await readJournal();
  return creations.filter(({ state, machineId }) => state === 'cleaning-up' || (state === 'running' && !machineId))
    .map(({ accountId, name, machineKey, resources, ref }) => ({ accountId, name, machineKey, resources: { ...resources, ...ref?.resources } }));
}

const restartProblem = (): FleetProblem => fleetProblem('MACHINE_BOOT_FAILED', 'FLUJO was closed while the machine was being made.', {
  action: 'Make the machine again.',
});

/** Continues or removes one unfinished creation. Answers false while its removal waits to be tried again. */
async function resumeOne(record: CreationRecord): Promise<boolean> {
  if (runningCreations.has(record.creationId)) return true;
  if (record.state === 'cleaning-up') return cleanUpCreation(record, null, record.reason ?? record.problem ?? restartProblem());
  if (record.machineId) {
    startRun(record.creationId, record.accountId);
    return true;
  }
  if (record.calls.length === 0) {
    await changeCreation(record.creationId, (value) => ({ ...value, state: 'cleaned-up', problem: restartProblem() }));
    stepEvent(record, record.step, 'FLUJO was closed before the machine was made; nothing was made.', { problem: restartProblem() });
    return true;
  }
  const joinStillValid = Date.parse(record.joinExpiresAt) - Date.now() > RESUME_MARGIN_MS;
  if (record.ref && joinStillValid) {
    const account = await openAccount(record.accountId);
    const found = await adapterFor(record.provider).find(account, record.machineKey, { ...record.resources, ...record.ref.resources }, { signal: AbortSignal.timeout(60_000) });
    if (found) {
      stepEvent(record, 'boot', 'FLUJO restarted; continuing with the machine the provider still has.');
      startRun(record.creationId, record.accountId, { ref: { ...record.ref, providerMachineId: found.ref.providerMachineId, resources: { ...record.ref.resources, ...found.ref.resources } }, address: found.address });
      return true;
    }
  }
  return cleanUpCreation(record, null, restartProblem());
}

/**
 * Called on every power sweep: continues or removes every creation left unfinished by a restart, by asking the
 * provider what exists, and tries again to remove what a failed creation left when the provider could not be reached
 * then. Answers false while one of them could not be checked or removed yet. Creations this process is running are
 * left to their run.
 */
export async function resumeCreations(): Promise<boolean> {
  const journal = await readJournal();
  let handled = true;
  const unfinished = journal.creations.filter((value) => !runningCreations.has(value.creationId)
    && (value.state === 'cleaning-up' || (value.state === 'running' && Date.parse(value.startedAt) < processStartedAt)));
  for (const record of unfinished) {
    try {
      if (await resumeOne(record)) waitingTold.delete(record.creationId);
      else handled = false;
    } catch (error) {
      handled = false;
      const problem = problemFrom(error);
      if (waitingTold.get(record.creationId) === problem.message) continue;
      waitingTold.set(record.creationId, problem.message);
      recordFleetEvent({ kind: 'problem', creationId: record.creationId, text: `"${record.name}" could not be checked after the restart; FLUJO tries again every minute.`, problem });
    }
  }
  if (!runState.__flujoFleetActionsResumed) {
    for (const managed of journal.machines.filter((value) => value.pending)) {
      const action = managed.pending?.action;
      await changeManaged(managed.machineId, (value) => value && { ...value, pending: undefined });
      powerEntry(managed.machineId).stateAt = 0;
      recordFleetEvent({ kind: 'machine.state', machineId: managed.machineId, text: `FLUJO was closed during "${action}"; the machine's state is read again from the provider.` });
    }
    runState.__flujoFleetActionsResumed = true;
  }
  return handled;
}

// ---------- Power state, shared with power.ts ----------

export interface PowerEntry {
  lastActivity: number;
  calls: number;
  state?: FleetMachineState;
  stateAt?: number;
  cost?: FleetCostHint;
  waking?: Promise<void>;
  lastKeepAlive?: number;
  unreachable?: number;
  /** The person was told that this machine is too slow to say whether it works. */
  toldSlow?: boolean;
  lastProblem?: string;
  /** When the provider last could not say whether the machine runs; calls go ahead meanwhile. */
  statusFailedAt?: number;
  told?: FleetToldAction;
}

const powerEntries = (runState.__flujoFleetPower ??= new Map());

export function powerEntry(machineId: string): PowerEntry {
  let entry = powerEntries.get(machineId);
  if (!entry) {
    entry = { lastActivity: processStartedAt, calls: 0 };
    powerEntries.set(machineId, entry);
  }
  return entry;
}

/** Called by `fleetFetch` on every call to a machine, so sleep-when-idle machines only sleep when nobody uses them. */
export function noteActivity(machineId: string): void {
  const entry = powerEntry(machineId);
  entry.lastActivity = Date.now();
  entry.calls += 1;
}

function setState(machineId: string, state: FleetMachineState, cost?: FleetCostHint): void {
  const entry = powerEntry(machineId);
  const isNew = entry.state !== state;
  entry.state = state;
  entry.stateAt = Date.now();
  if (cost) entry.cost = cost;
  if (isNew) tellChangeEverywhere('fleet');
}

/** States in which a call cannot reach the machine until it is woken. */
const ASLEEP: ReadonlySet<FleetMachineState> = new Set(['sleeping', 'stopping', 'offline']);

/** What this FLUJO last knew of a machine that answers calls; any other state is asked about before a call. */
const ANSWERING: ReadonlySet<FleetMachineState | undefined> = new Set([undefined, 'online', 'unknown']);

function knownAsleep(entry: PowerEntry): boolean {
  return entry.state !== undefined && ASLEEP.has(entry.state);
}

async function noteSleep(machineId: string, asleep: boolean): Promise<void> {
  await changeManaged(machineId, (record) => (!record || Boolean(record.sleptAt) === asleep ? record : { ...record, sleptAt: asleep ? new Date().toISOString() : undefined }));
}

async function putToSleep(machineId: string): Promise<boolean> {
  return Boolean((await readJournal()).machines.find((record) => record.machineId === machineId)?.sleptAt);
}

function recently(at: number | string | undefined, ms: number, now: number): boolean {
  const time = typeof at === 'string' ? Date.parse(at) : at;
  return time !== undefined && Number.isFinite(time) && now - time < ms;
}

const locks = (runState.__flujoFleetMachineLocks ??= new Map());

/** One provider action per machine at a time. */
function withMachineLock<T>(machineId: string, task: () => Promise<T>): Promise<T> {
  const previous = locks.get(machineId) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(task);
  locks.set(machineId, run);
  void run.finally(() => { if (locks.get(machineId) === run) locks.delete(machineId); }).catch(() => undefined);
  return run;
}

/**
 * Runs a provider action under the machine's lock. However it ends, nothing stays pending in the journal, so the
 * next action may call the provider again; a failed action leaves the state to be read again from the provider.
 */
function lockedAction<T>(machineId: string, task: () => Promise<T>): Promise<T> {
  return withMachineLock(machineId, async () => {
    try {
      return await task();
    } catch (error) {
      powerEntry(machineId).stateAt = 0;
      throw error;
    } finally {
      await changeManaged(machineId, (record) => (record?.pending ? { ...record, pending: undefined } : record));
    }
  });
}

async function managedLink(machineId: string): Promise<FleetLinkRecord & { managed: FleetProviderMachineRef }> {
  const link = await getLink(machineId);
  if (!link || link.revokedAt) throw FleetError.of('NOT_LINKED', 'This machine is not connected here.');
  if (!link.managed) {
    throw FleetError.of('INVALID_REQUEST', `"${machineName(link)}" was not made by this FLUJO, so it cannot be woken, put to sleep, resized or deleted from here.`, {
      action: 'Open that FLUJO itself to change it.',
    });
  }
  return link as FleetLinkRecord & { managed: FleetProviderMachineRef };
}

async function runtimeFor(machineId: string, ref: FleetProviderMachineRef, image: string): Promise<ProviderRuntime> {
  const managed = (await readJournal()).machines.find((record) => record.machineId === machineId);
  if (!managed?.sealedSeal && (ref.provider === 'modal' || ref.provider === 'runpod')) {
    throw FleetError.of('INTERNAL', 'This machine\'s own sealing secret is missing here, so it cannot be started again with its data.', {
      action: 'Copy what you need from it while it runs, then delete it and make a new one.',
    });
  }
  return {
    image,
    env: {},
    secrets: managed?.sealedSeal ? { FLUJO_FLEET_SEAL_SECRET: await openFleetSecret(managed.sealedSeal) } : {},
  };
}

/** The image the machine runs now; machines found again after a restart may not know theirs. */
async function currentImage(ref: FleetProviderMachineRef, signal: AbortSignal): Promise<string> {
  return ref.image || officialImage(signal);
}

/**
 * A Modal wake or a RunPod resize gives the machine a new address. The link keeps the provider's new reference and
 * address (`managed.url`, tried first) and the address it learned before is moved along; the other machine's signed
 * card stays as that machine wrote it.
 */
async function applyChange(machineId: string, change: ProviderChange): Promise<void> {
  await updateLink(machineId, (link) => {
    const previous = link.managed?.url;
    const address = !link.address || link.address === previous ? change.address : link.address;
    return { ...link, managed: { ...change.ref, url: change.address }, address };
  });
}

function bounded(ms: number): AbortSignal {
  return AbortSignal.timeout(ms);
}

/** The provider's answer, or PROVIDER_UNAVAILABLE after `ms` (some provider SDKs take no signal). */
function within<T>(promise: Promise<T>, ms: number, provider: FleetProvider): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(FleetError.of('PROVIDER_UNAVAILABLE', `${PROVIDER_NAMES[provider]} did not answer within ${Math.round(ms / 1000)} seconds.`, {
      action: 'Check the internet connection; FLUJO asks again in a minute.',
    })), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Starts a machine the provider does not report as running, and waits (bounded) until it answers. */
async function wakeFrom(link: FleetLinkRecord & { managed: FleetProviderMachineRef }, adapter: FleetProviderAdapter, account: ProviderAccount, status: ProviderStatus): Promise<string> {
  const machineId = link.machineId;
  const name = machineName(link);
  if (status.state === 'online') {
    setState(machineId, 'online', status.cost);
    return status.address ?? link.managed.url ?? '';
  }
  if (status.state === 'failed' || status.state === 'deleting') {
    setState(machineId, status.state);
    throw FleetError.of('MACHINE_BOOT_FAILED', `${PROVIDER_NAMES[link.managed.provider]} reports "${name}" as broken or gone.`, {
      detail: status.detail, action: 'Restart it from its menu, or delete it and make a new one.',
    });
  }
  const signal = bounded(adapter.bootTimeoutMs + 5 * 60_000);
  setState(machineId, 'waking');
  recordFleetEvent({ kind: 'machine.state', machineId, text: `Waking "${name}".` });
  await noteSleep(machineId, false);
  let address = status.address ?? link.managed.url ?? '';
  if (status.state !== 'starting') {
    const runtime = await runtimeFor(machineId, link.managed, await currentImage(link.managed, signal));
    const change = await adapter.wake(account, link.managed, runtime, { signal, journal: actionJournal(machineId, 'wake') });
    if (change.address !== link.managed.url || change.ref.providerMachineId !== link.managed.providerMachineId) await applyChange(machineId, change);
    address = change.address;
  }
  await waitForCard(address, adapter.bootTimeoutMs, { signal, machineId, image: link.managed.image });
  setState(machineId, 'online');
  recordFleetEvent({ kind: 'machine.state', machineId, text: `"${name}" is awake.` });
  return address;
}

async function wakeNow(link: FleetLinkRecord & { managed: FleetProviderMachineRef }, adapter: FleetProviderAdapter, account: ProviderAccount): Promise<string> {
  const status = await within(adapter.status(account, link.managed, { signal: bounded(STATUS_CHECK_MS) }), STATUS_CHECK_MS, link.managed.provider);
  return wakeFrom(link, adapter, account, status);
}

function tellOnce(link: FleetLinkRecord, text: string, error: unknown): void {
  const entry = powerEntry(link.machineId);
  const problem = problemFrom(error);
  if (entry.lastProblem === problem.message) return;
  entry.lastProblem = problem.message;
  recordFleetEvent({ kind: 'problem', machineId: link.machineId, text, problem });
}

/**
 * Wakes a sleeping managed machine and waits (bounded) until it answers. A no-op for machines Fleet does not manage.
 * Only a machine its provider reports as not running is woken. When the provider cannot be asked (its API is down,
 * the key was revoked), the call goes ahead unless the machine is known to be asleep: a running machine still answers.
 * A machine that answered within the last minute is not asked about again, unless an action (restart, update,
 * resize, sleep) is running on it: then the call waits for that action and the machine is checked after it.
 */
export async function ensureAwake(machineId: string): Promise<void> {
  const link = await getLink(machineId);
  if (!link?.managed || link.revokedAt) return;
  const entry = powerEntry(machineId);
  if (entry.waking) return entry.waking;
  const now = Date.now();
  if (!locks.has(machineId)) {
    if (entry.state === 'online' && recently(entry.stateAt, AWAKE_FRESH_MS, now)) return;
    if (ANSWERING.has(entry.state) && (recently(link.lastSeenAt, AWAKE_FRESH_MS, now) || recently(entry.statusFailedAt, AWAKE_FRESH_MS, now))) return;
  }
  entry.waking = lockedAction(machineId, async () => {
    if (entry.state === 'online' && recently(entry.stateAt, AWAKE_FRESH_MS, Date.now())) return;
    const current = await managedLink(machineId);
    const adapter = adapterFor(current.managed.provider);
    let account: ProviderAccount;
    let status: ProviderStatus;
    try {
      account = await openAccount(current.managed.accountId);
      status = await within(adapter.status(account, current.managed, { signal: bounded(STATUS_CHECK_MS) }), STATUS_CHECK_MS, current.managed.provider);
    } catch (error) {
      if (knownAsleep(entry)) throw error;
      entry.statusFailedAt = Date.now();
      tellOnce(current, `${PROVIDER_NAMES[current.managed.provider]} could not say whether "${machineName(current)}" runs; calls to it go ahead.`, error);
      return;
    }
    entry.statusFailedAt = undefined;
    await wakeFrom(current, adapter, account, status);
  }).finally(() => { entry.waking = undefined; });
  return entry.waking;
}

/** The state of a cloud machine when it was asked for seconds ago or is changing right now. */
export function recentState(machineId: string): FleetMachineState | undefined {
  const { waking, state, stateAt = 0 } = powerEntry(machineId);
  if (waking) return 'waking';
  return Date.now() - stateAt < STATUS_FRESH_MS ? state : undefined;
}

/** Provider-side state and cost hint of a managed machine, for the machine view. */
export async function describeManaged(link: FleetLinkRecord): Promise<{ state?: FleetMachineState; cost?: FleetCostHint }> {
  const ref = link.managed;
  if (!ref) return {};
  const adapter = adapterFor(ref.provider);
  const storage = ref.resources.storage === 'machine-disk' || ref.resources.storage === 'network-volume' ? ref.resources.storage : undefined;
  const cost = adapter.costHint({ size: ref.size, power: ref.power, ...(storage ? { storage } : {}) });
  const entry = powerEntry(link.machineId);
  const recent = recentState(link.machineId);
  if (recent) return { state: recent, cost: { ...cost, ...entry.cost } };
  try {
    const account = await openAccount(ref.accountId);
    const status = await adapter.status(account, ref, { signal: bounded(15_000) });
    setState(link.machineId, status.state, status.cost);
    entry.lastProblem = undefined;
    return { state: status.state, cost: { ...cost, ...status.cost } };
  } catch (error) {
    tellOnce(link, `The state of "${machineName(link)}" could not be read from ${PROVIDER_NAMES[ref.provider]}.`, error);
    return { state: 'unknown', cost };
  }
}

type ManagedLink = FleetLinkRecord & { managed: FleetProviderMachineRef };

/** Starts the machine again on the image it runs, keeping its data. Runs under the machine's lock. */
async function restartLocked(link: ManagedLink, adapter: FleetProviderAdapter, account: ProviderAccount): Promise<FleetMachineActionResult> {
  const machineId = link.machineId;
  const signal = bounded(fleetActionLimitMs('restart', adapter.bootTimeoutMs));
  setState(machineId, 'starting');
  await noteSleep(machineId, false);
  const change = await adapter.restart(account, link.managed, await runtimeFor(machineId, link.managed, await currentImage(link.managed, signal)), { signal, journal: actionJournal(machineId, 'restart') });
  await applyChange(machineId, change);
  await waitForCard(change.address, adapter.bootTimeoutMs, { signal, machineId, image: change.ref.image });
  setState(machineId, 'online');
  recordFleetEvent({ kind: 'machine.state', machineId, text: `"${machineName(link)}" restarted.` });
  return { machineId, state: 'online', address: change.address };
}

async function statusNow(link: ManagedLink, adapter: FleetProviderAdapter, account: ProviderAccount): Promise<ProviderStatus> {
  const status = await within(adapter.status(account, link.managed, { signal: bounded(STATUS_CHECK_MS) }), STATUS_CHECK_MS, link.managed.provider);
  setState(link.machineId, status.state, status.cost);
  return status;
}

/** When the running Modal sandbox started; Modal ends it 24 hours later. */
export function sandboxStartedAt(ref: FleetProviderMachineRef): string {
  return ref.resources.startedAt ?? ref.createdAt;
}

/**
 * For the power sweep: replaces a sandbox that has run since `startedAt` with a new one on the same volume, before
 * Modal's 24-hour limit. Under the machine's lock it checks again that this sandbox still runs, so a sleep, restart
 * or update that came first wins. Answers whether it renewed the machine.
 */
export function renewMachine(machineId: string, startedAt: string): Promise<boolean> {
  return lockedAction(machineId, async () => {
    const link = await managedLink(machineId);
    if (sandboxStartedAt(link.managed) !== startedAt) return false;
    const adapter = adapterFor(link.managed.provider);
    const account = await openAccount(link.managed.accountId);
    if ((await statusNow(link, adapter, account)).state !== 'online') return false;
    recordFleetEvent({ kind: 'machine.state', machineId, text: `Renewing "${machineName(link)}" before Modal's 24-hour limit; its data stays.` });
    await restartLocked(link, adapter, account);
    return true;
  });
}

/**
 * For the power sweep: starts an always-on machine that its provider ended by itself, unless a sleep action put it
 * to sleep. Checked under the machine's lock, so a sleep that came first wins. Answers whether it started it.
 */
export function restoreMachine(machineId: string): Promise<boolean> {
  return lockedAction(machineId, async () => {
    const link = await managedLink(machineId);
    if (link.managed.power !== 'always-on' || await putToSleep(machineId)) return false;
    const adapter = adapterFor(link.managed.provider);
    const account = await openAccount(link.managed.accountId);
    const status = await statusNow(link, adapter, account);
    if (status.state !== 'sleeping' && status.state !== 'offline') return false;
    recordFleetEvent({ kind: 'machine.state', machineId, text: `"${machineName(link)}" is always on but was not running; it is started again and its data stays.` });
    await wakeFrom(link, adapter, account, status);
    return true;
  });
}

/** What a person told the machine last, as long as it is on its way or after it did not work. */
export const toldOf = (machineId: string): FleetToldAction | undefined => powerEntries.get(machineId)?.told;

function setTold(machineId: string, told?: FleetToldAction): void {
  powerEntry(machineId).told = told;
  tellChangeEverywhere('fleet');
}

/** The person has seen that it did not work. */
export function forgetFailedAction(machineId: string): void {
  if (toldOf(machineId)?.problem) setTold(machineId);
}

/** Every page shows on the machine that it works on this, and then that it did not work; something told later counts instead. */
async function shownAsTold<T>(machineId: string, action: FleetToldAction['action'], work: () => Promise<T>): Promise<T> {
  const told: FleetToldAction = { action };
  const isLast = () => toldOf(machineId) === told;
  setTold(machineId, told);
  try {
    const result = await work();
    if (isLast()) setTold(machineId);
    return result;
  } catch (error) {
    if (isLast()) setTold(machineId, { action, problem: problemFrom(error) });
    throw error;
  }
}

/** Tells a machine to do something and does not wait until that is done. */
export async function startMachineAction(machineId: string, action: FleetMachineAction): Promise<void> {
  await managedLink(machineId);
  machineAction(machineId, action).catch(error => log.info(`"${action.action}" did not work on ${machineId}`, error));
}

/**
 * Wake, sleep, restart, update, resize, change the power mode, or delete a machine Fleet made. `byItself`: nobody asked
 * for it, so no page shows it as what the person told the machine.
 */
export async function machineAction(machineId: string, action: FleetMachineAction, { byItself = false } = {}): Promise<FleetMachineActionResult> {
  const kind = action && typeof action === 'object' ? action.action : undefined;
  if (!['wake', 'sleep', 'restart', 'update', 'resize', 'set-power', 'delete'].includes(String(kind))) {
    throw FleetError.of('INVALID_REQUEST', 'Pick wake, sleep, restart, update, resize, set-power or delete.');
  }
  await managedLink(machineId);
  const work = () => lockedAction(machineId, async (): Promise<FleetMachineActionResult> => {
    const link = await managedLink(machineId);
    const adapter = adapterFor(link.managed.provider);
    const account = await openAccount(link.managed.accountId);
    const signal = bounded(fleetActionLimitMs(action.action, adapter.bootTimeoutMs));
    const journal = actionJournal(machineId, action.action);
    const name = machineName(link);
    switch (action.action) {
      case 'wake': {
        const address = await wakeNow(link, adapter, account);
        return { machineId, state: 'online', address };
      }
      case 'sleep': {
        setState(machineId, 'stopping');
        await noteSleep(machineId, true);
        await adapter.sleep(account, link.managed, { signal, journal });
        setState(machineId, 'sleeping');
        recordFleetEvent({ kind: 'machine.state', machineId, text: `"${name}" is asleep.` });
        return { machineId, state: 'sleeping' };
      }
      case 'restart':
        return restartLocked(link, adapter, account);
      case 'update': {
        if (!adapter.update) {
          throw FleetError.of('INVALID_REQUEST', `${PROVIDER_NAMES[link.managed.provider]} machines cannot change their FLUJO version from here.`, {
            action: 'Make a new machine, copy your things to it on the page Machines, then delete this one.',
          });
        }
        const image = await officialImage(signal);
        setState(machineId, 'starting');
        await noteSleep(machineId, false);
        const change = await adapter.update(account, link.managed, await runtimeFor(machineId, link.managed, image), { signal, journal });
        await applyChange(machineId, { ...change, ref: { ...change.ref, image } });
        await waitForCard(change.address, adapter.bootTimeoutMs, { signal, machineId, image });
        setState(machineId, 'online');
        const version = imageVersion(image);
        recordFleetEvent({ kind: 'machine.state', machineId, text: `"${name}" now runs ${version ? `FLUJO ${version}` : image}; its data stayed.` });
        return { machineId, state: 'online', address: change.address };
      }
      case 'resize': {
        const size = cleanSize(action.size);
        const before = await adapter.status(account, link.managed, { signal });
        const change = await adapter.resize(account, link.managed, size, await runtimeFor(machineId, link.managed, await currentImage(link.managed, signal)), { signal, journal });
        await applyChange(machineId, change);
        const after = await adapter.status(account, change.ref, { signal });
        if (before.state === 'online' && after.state !== 'online' && after.state !== 'failed') {
          await waitForCard(change.address, adapter.bootTimeoutMs, { signal, machineId, image: change.ref.image });
          setState(machineId, 'online');
        } else {
          setState(machineId, after.state);
        }
        if (powerEntry(machineId).state === 'online') await noteSleep(machineId, false);
        recordFleetEvent({ kind: 'machine.state', machineId, text: `"${name}" now has ${size.cpus} CPUs and ${size.memoryGb} GB.` });
        return { machineId, state: powerEntry(machineId).state ?? 'unknown', address: change.address };
      }
      case 'set-power': {
        const power = cleanPower(action.power);
        const idleMinutes = action.idleMinutes === undefined ? link.managed.idleMinutes : cleanIdle(action.idleMinutes);
        const ref: FleetProviderMachineRef = { ...link.managed, power, idleMinutes };
        await adapter.setPower?.(account, ref, { signal, journal });
        await updateLink(machineId, (value) => ({ ...value, managed: value.managed ? { ...value.managed, power, idleMinutes } : value.managed }));
        recordFleetEvent({ kind: 'machine.state', machineId, text: power === 'always-on' ? `"${name}" stays on.` : `"${name}" sleeps after ${idleMinutes} minutes without use.` });
        return { machineId, state: powerEntry(machineId).state ?? 'unknown' };
      }
      case 'delete': {
        setState(machineId, 'deleting');
        await adapter.remove(account, link.managed, { signal, journal });
        await unlink(machineId, { gone: true });
        await changeManaged(machineId, () => undefined);
        powerEntries.delete(machineId);
        recordFleetEvent({ kind: 'machine.deleted', machineId, text: `"${name}" was deleted at ${PROVIDER_NAMES[link.managed.provider]}.` });
        readAccountSoon(link.managed.accountId);
        return { machineId, state: 'offline' };
      }
    }
  });
  return byItself ? work() : shownAsTold(machineId, action.action, work);
}
