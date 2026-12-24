import { promises as fs, type BigIntStats } from 'node:fs';
import { randomUUID } from 'node:crypto';
import {
  getCurrentWorkspace,
  normalizeWorkspaceName,
  runWithWorkspace,
} from '@/utils/workspace';
import {
  captureWorkspaceSnapshot,
  copyWorkspaceAhead,
  SnapshotArchiveError,
  writeWorkspaceSnapshotArchive,
  resolveSnapshotKey,
  type LeftOutChatFile,
  type SnapshotCopy,
} from './snapshotArchive';
import {
  withWorkspaceRecoveryCapture,
  workspaceMutationStatus,
} from './workspaceMutationGate';
import { WORKSPACE_LAYOUT_VERSION } from './layoutVersion';
import { getWorkerCompatibility, type WorkerCompatibility } from './workerCompatibility';
import { openSnapshotDownload } from './snapshotStreaming';
import type { EnvelopeVersion } from './snapshotTransfer';
import { waitingLine } from '@/utils/waitingLine';
import { sleep } from '@/backend/utils/sleep';
import { abortable } from '@/utils/abortable';
import { fileErrorCode } from '@/utils/transientFileRetry';
import { testSetting } from '@/shared/testSetting';

const DEFAULT_SESSION_TTL_MS = 15 * 60 * 1000;
const MAX_SESSION_TTL_MS = 60 * 60 * 1000;
/** How long new writes wait for running ones to end before they go ahead and the snapshot tries again. */
const DEFAULT_DRAIN_MS = 30_000;
const MAX_DRAIN_MS = 60_000;
const DRAIN_PAUSE_MS = 5_000;
const SESSION_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type SnapshotState =
  | 'beginning'
  | 'staging'
  | 'ready'
  | 'finalized'
  | 'aborted'
  | 'failed';

export interface SnapshotInfo {
  sessionId: string;
  workspace: string;
  generation: number;
  state: SnapshotState;
  createdAt: string;
  expiresAt: string;
  bytesStaged: number;
  /** How much there is to copy, as far as that is known. */
  bytesTotal?: number;
  bytesPacked?: number;
  filesStaged: number;
  /** Files people added to chats that were too large to go along. */
  leftOutChatFiles?: LeftOutChatFile[];
  archiveBytes?: number;
  sha256?: string;
  plaintextSha256?: string;
  encrypted?: boolean;
  encryptionVersion?: 0 | 1 | EnvelopeVersion;
  recipientKeyUsed?: boolean;
  errorCode?: string;
  error?: string;
}

interface SnapshotSessionRecord {
  sessionId: string;
  workspace: string;
  generation: number;
  state: SnapshotState;
  createdAtMs: number;
  expiresAtMs: number;
  bytesStaged: number;
  bytesTotal?: number;
  bytesPacked?: number;
  filesStaged: number;
  /** Files people added to chats that were too large to go along. */
  leftOutChatFiles?: LeftOutChatFile[];
  archiveBytes?: number;
  sha256?: string;
  plaintextSha256?: string;
  encrypted?: boolean;
  encryptionVersion?: 0 | 1 | EnvelopeVersion;
  archiveIdentity?: BigIntStats;
  envelopeVersion: EnvelopeVersion;
  recipientKeyUsed?: boolean;
  archivePath?: string;
  stagingDir?: string;
  errorCode?: string;
  error?: string;
  abortRequested: boolean;
  controller: AbortController;
  flowIds?: string[];
  recipientKey?: string;
  expiryTimer?: ReturnType<typeof setTimeout>;
}

export class SnapshotCoordinatorError extends Error {
  constructor(
    readonly code:
      | 'SNAPSHOT_NOT_FOUND'
      | 'SNAPSHOT_NOT_READY'
      | 'SNAPSHOT_EXPIRED'
      | 'SNAPSHOT_INTEGRITY',
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'SnapshotCoordinatorError';
  }
}

declare global {
  var __flujoWorkspaceSnapshotSessions:
    | Map<string, SnapshotSessionRecord>
    | undefined;
}

const copies = waitingLine('workspace snapshots', { places: () => 1 });

/** Snapshots by their session id. */
const sessions = globalThis.__flujoWorkspaceSnapshotSessions
  ?? (globalThis.__flujoWorkspaceSnapshotSessions = new Map());

function sessionTtlMs(): number {
  const configured = Number.parseInt(testSetting('FLUJO_SNAPSHOT_SESSION_TTL_MS') ?? '', 10);
  if (!Number.isSafeInteger(configured) || configured <= 0) return DEFAULT_SESSION_TTL_MS;
  return Math.min(configured, MAX_SESSION_TTL_MS);
}

function drainMs(): number {
  const configured = Number.parseInt(testSetting('FLUJO_SNAPSHOT_CAPTURE_TIMEOUT_MS') ?? '', 10);
  if (!Number.isSafeInteger(configured) || configured <= 0) return DEFAULT_DRAIN_MS;
  return Math.min(configured, MAX_DRAIN_MS);
}

function publicInfo(session: SnapshotSessionRecord): SnapshotInfo {
  return {
    sessionId: session.sessionId,
    workspace: session.workspace,
    generation: session.generation,
    state: session.state,
    createdAt: new Date(session.createdAtMs).toISOString(),
    expiresAt: new Date(session.expiresAtMs).toISOString(),
    bytesStaged: session.bytesStaged,
    bytesTotal: session.bytesTotal,
    bytesPacked: session.bytesPacked,
    filesStaged: session.filesStaged,
    leftOutChatFiles: session.leftOutChatFiles,
    archiveBytes: session.archiveBytes,
    sha256: session.sha256,
    plaintextSha256: session.plaintextSha256,
    encrypted: session.encrypted,
    encryptionVersion: session.encryptionVersion,
    recipientKeyUsed: session.recipientKeyUsed,
    errorCode: session.errorCode,
    error: session.error,
  };
}

function isTerminal(state: SnapshotState): boolean {
  return state === 'finalized' || state === 'aborted' || state === 'failed';
}

async function removeStaging(session: SnapshotSessionRecord): Promise<void> {
  const stagingDir = session.stagingDir;
  session.archivePath = undefined;
  session.stagingDir = undefined;
  if (stagingDir) {
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

function clearExpiryTimer(session: SnapshotSessionRecord): void {
  if (!session.expiryTimer) return;
  clearTimeout(session.expiryTimer);
  session.expiryTimer = undefined;
}

async function expireSession(session: SnapshotSessionRecord): Promise<void> {
  if (isTerminal(session.state)) return;
  clearExpiryTimer(session);
  session.abortRequested = true;
  session.state = 'aborted';
  session.errorCode = 'SNAPSHOT_EXPIRED';
  session.controller.abort(new Error('Snapshot session expired.'));
  await removeStaging(session);
}

async function expireIfNeeded(session: SnapshotSessionRecord): Promise<void> {
  if (Date.now() <= session.expiresAtMs || isTerminal(session.state)) return;
  await expireSession(session);
}

/** A session lives as long as somebody asks for it, however long the copy or its download takes. */
function keepAlive(session: SnapshotSessionRecord): void {
  if (isTerminal(session.state)) return;
  const ttlMs = sessionTtlMs();
  session.expiresAtMs = Date.now() + ttlMs;
  if (session.expiryTimer) return;
  const check = () => {
    session.expiryTimer = undefined;
    const left = session.expiresAtMs - Date.now();
    if (left > 0) arm(left);
    else void runWithWorkspace(session.workspace, () => expireSession(session));
  };
  const arm = (ms: number) => {
    session.expiryTimer = setTimeout(check, ms);
    session.expiryTimer.unref?.();
  };
  arm(ttlMs);
}

/** Finished sessions can be asked about for as long again as a session lives without anybody asking. */
function forgetFinished(): void {
  for (const [id, session] of sessions) {
    if (isTerminal(session.state) && Date.now() - session.expiresAtMs > sessionTtlMs()) sessions.delete(id);
  }
}

function requireSession(workspace: string, sessionId: string): SnapshotSessionRecord {
  if (!SESSION_ID_PATTERN.test(sessionId)) {
    throw new SnapshotCoordinatorError(
      'SNAPSHOT_NOT_FOUND',
      404,
      'Snapshot session was not found.',
    );
  }
  const session = sessions.get(sessionId);
  if (!session || session.workspace !== workspace) {
    throw new SnapshotCoordinatorError(
      'SNAPSHOT_NOT_FOUND',
      404,
      'Snapshot session was not found.',
    );
  }
  return session;
}

/** Writers that do not come to an end are let go in between, so nobody waits for the snapshot and it still gets its moment. */
async function whileWritersWait<T>(session: SnapshotSessionRecord, task: (generation: number) => Promise<T>): Promise<T> {
  const { signal } = session.controller;
  for (;;) {
    try {
      return await withWorkspaceRecoveryCapture(task, { workspace: session.workspace, timeoutMs: drainMs(), signal });
    } catch (error) {
      if (!(error instanceof Error) || !['WorkspaceSnapshotBusyError', 'WorkspaceSnapshotTimeoutError'].includes(error.name)) throw error;
      await abortable(sleep(DRAIN_PAUSE_MS), signal);
    }
  }
}

async function prepareSession(session: SnapshotSessionRecord): Promise<void> {
  let captured: Awaited<ReturnType<typeof captureWorkspaceSnapshot>> | undefined;
  let ahead: SnapshotCopy | undefined;
  const { signal } = session.controller;
  try {
    session.state = 'staging';
    ahead = await copyWorkspaceAhead(session.workspace, { signal, onProgress: (copied, total) => {
      session.bytesStaged = copied;
      session.bytesTotal = total;
    } });
    captured = await whileWritersWait(session, async generation => {
      session.generation = generation;
      signal.throwIfAborted();
      captured = await captureWorkspaceSnapshot(session.workspace, generation,
        { signal, flowIds: session.flowIds, recipientKey: session.recipientKey, envelopeVersion: session.envelopeVersion, ahead });
      return captured;
    });
    signal.throwIfAborted();
    session.bytesStaged = captured.bytes;
    session.filesStaged = captured.files;
    session.leftOutChatFiles = captured.manifest.leftOutChatFiles;
    session.bytesTotal = captured.bytes;
    // Source bytes are immutable encrypted spool ranges before writers resume.

    const archive = await writeWorkspaceSnapshotArchive(captured, { signal, onProgress: packed => { session.bytesPacked = packed; } });
    session.archiveIdentity = archive.identity;
    session.archivePath = archive.archivePath;
    session.stagingDir = archive.stagingDir;
    session.archiveBytes = archive.size;
    session.sha256 = archive.sha256;
    session.plaintextSha256 = archive.plaintextSha256;
    session.encrypted = archive.encrypted;
    session.encryptionVersion = archive.encryptionVersion ?? (archive.encrypted ? 1 : 0);
    session.recipientKeyUsed = archive.recipientKeyUsed ?? false;
    session.recipientKey = undefined;
    await captured.dispose?.();
    captured = undefined;

    if (session.abortRequested) {
      session.state = 'aborted';
      await removeStaging(session);
      return;
    }
    session.state = 'ready';
  } catch (error) {
    if (session.abortRequested) {
      session.state = 'aborted';
    } else {
      session.state = 'failed';
      clearExpiryTimer(session);
      session.errorCode = error instanceof SnapshotArchiveError
        ? error.code
        : ['ENOSPC', 'EDQUOT'].includes(fileErrorCode(error) ?? '') ? 'DISK_FULL' : 'SNAPSHOT_FAILED';
      // Archive errors are deliberately credential-free, actionable preflight
      // messages. Never expose arbitrary filesystem/parser/provider exceptions.
      session.error = error instanceof SnapshotArchiveError ? error.message : undefined;
    }
    await removeStaging(session);
  } finally {
    session.recipientKey = undefined;
    if (captured) await captured.dispose?.().catch(() => undefined);
    else await ahead?.store.close().catch(() => undefined);
  }
}

export const snapshotCoordinator = {
  async info(workspace = getCurrentWorkspace()): Promise<{
    workspace: string;
    layoutVersion: number;
    workerCompatibility: WorkerCompatibility;
    capability: 'available' | 'busy';
    coherence: 'registered-flujo-writers';
    externalRootsIncluded: false;
    activeOperation: SnapshotInfo | null;
  }> {
    const normalizedWorkspace = normalizeWorkspaceName(workspace);
    const session = [...sessions.values()].find(({ workspace: owner, state }) => owner === normalizedWorkspace && !isTerminal(state));
    if (session) await expireIfNeeded(session);
    const mutation = workspaceMutationStatus(normalizedWorkspace);
    const active = session && !isTerminal(session.state) ? publicInfo(session) : null;
    return {
      workspace: normalizedWorkspace,
      layoutVersion: WORKSPACE_LAYOUT_VERSION,
      workerCompatibility: getWorkerCompatibility(),
      capability: active || mutation.blocked ? 'busy' : 'available',
      coherence: 'registered-flujo-writers',
      externalRootsIncluded: false,
      activeOperation: active,
    };
  },

  async begin(workspace = getCurrentWorkspace(), options: { flowIds?: string[]; recipientKey?: string; envelopeVersion?: EnvelopeVersion } = {}): Promise<SnapshotInfo> {
    if (options.recipientKey !== undefined) resolveSnapshotKey(options.recipientKey)?.fill(0);
    const normalizedWorkspace = normalizeWorkspaceName(workspace);
    forgetFinished();

    const now = Date.now();
    const { envelopeVersion = 2 } = options;
    const session: SnapshotSessionRecord = {
      sessionId: randomUUID(),
      workspace: normalizedWorkspace,
      generation: workspaceMutationStatus(normalizedWorkspace).generation,
      state: 'beginning',
      createdAtMs: now,
      expiresAtMs: now,
      envelopeVersion,
      bytesStaged: 0,
      filesStaged: 0,
      abortRequested: false,
      controller: new AbortController(),
      flowIds: options.flowIds ? [...options.flowIds] : undefined,
      recipientKey: options.recipientKey,
      encryptionVersion: options.recipientKey !== undefined || process.env.FLUJO_WORKER_SNAPSHOT_KEY !== undefined ? envelopeVersion : 0,
    };
    sessions.set(session.sessionId, session);
    keepAlive(session);
    // One at a time: each needs the disk for itself. Whoever comes second waits for its turn.
    void copies.run(() => runWithWorkspace(normalizedWorkspace, () => prepareSession(session)), { signal: session.controller.signal })
      .catch(() => undefined);
    return publicInfo(session);
  },

  async status(
    sessionId: string,
    workspace = getCurrentWorkspace(),
  ): Promise<SnapshotInfo> {
    const normalizedWorkspace = normalizeWorkspaceName(workspace);
    const session = requireSession(normalizedWorkspace, sessionId);
    await expireIfNeeded(session);
    keepAlive(session);
    return publicInfo(session);
  },

  async readDownload(
    sessionId: string,
    workspace = getCurrentWorkspace(),
    startAt: (archive: { size: number; sha256: string }) => number = () => 0,
  ): Promise<{ content: ReadableStream<Uint8Array>; start: number; sha256: string; plaintextSha256: string; encrypted: boolean; encryptionVersion: number; recipientKeyUsed: boolean; size: number }> {
    const normalizedWorkspace = normalizeWorkspaceName(workspace);
    const session = requireSession(normalizedWorkspace, sessionId);
    await expireIfNeeded(session);
    if (session.errorCode === 'SNAPSHOT_EXPIRED') {
      throw new SnapshotCoordinatorError(
        'SNAPSHOT_EXPIRED',
        410,
        'Snapshot session has expired.',
      );
    }
    if (
      session.state !== 'ready'
      || !session.archivePath
      || !session.sha256
      || session.archiveBytes === undefined
    ) {
      throw new SnapshotCoordinatorError(
        'SNAPSHOT_NOT_READY',
        409,
        'Snapshot archive is not ready.',
      );
    }

    let content: ReadableStream<Uint8Array>;
    const start = startAt({ size: session.archiveBytes, sha256: session.sha256 });
    try {
      content = await openSnapshotDownload(session.archivePath, session.archiveBytes, session.sha256, session.controller.signal, () => {
        if (session.state !== 'ready' || Date.now() > session.expiresAtMs) throw new Error('Snapshot session is no longer available.');
        keepAlive(session);
      }, { start, identity: session.archiveIdentity });
    } catch {
      session.state = 'failed';
      session.errorCode = 'SNAPSHOT_INTEGRITY';
      await removeStaging(session);
      throw new SnapshotCoordinatorError(
        'SNAPSHOT_INTEGRITY',
        500,
        'Snapshot archive failed its integrity check.',
      );
    }
    return { content, start, sha256: session.sha256, plaintextSha256: session.plaintextSha256 ?? session.sha256,
      encrypted: session.encrypted ?? false, encryptionVersion: session.encryptionVersion ?? 0, recipientKeyUsed: session.recipientKeyUsed ?? false, size: session.archiveBytes };
  },

  async finalize(
    sessionId: string,
    workspace = getCurrentWorkspace(),
  ): Promise<SnapshotInfo> {
    const normalizedWorkspace = normalizeWorkspaceName(workspace);
    const session = requireSession(normalizedWorkspace, sessionId);
    await expireIfNeeded(session);
    if (session.state === 'finalized') return publicInfo(session);
    if (session.state !== 'ready') {
      throw new SnapshotCoordinatorError(
        'SNAPSHOT_NOT_READY',
        409,
        'Only a ready snapshot can be finalized.',
      );
    }
    clearExpiryTimer(session);
    await removeStaging(session);
    session.state = 'finalized';
    return publicInfo(session);
  },

  async abort(
    sessionId: string,
    workspace = getCurrentWorkspace(),
  ): Promise<SnapshotInfo> {
    const normalizedWorkspace = normalizeWorkspaceName(workspace);
    const session = requireSession(normalizedWorkspace, sessionId);
    if (session.state === 'aborted') return publicInfo(session);
    if (session.state === 'finalized') {
      throw new SnapshotCoordinatorError(
        'SNAPSHOT_NOT_READY',
        409,
        'A finalized snapshot cannot be aborted.',
      );
    }
    clearExpiryTimer(session);
    session.abortRequested = true;
    session.state = 'aborted';
    session.controller.abort(new Error('Snapshot session was aborted.'));
    await removeStaging(session);
    return publicInfo(session);
  },
};
