import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import type OpenAI from 'openai';
import { createLogger } from '@/utils/logger';
import { getWorkspaceDataDir } from '@/utils/workspace';
import { readStableFile } from '@/utils/readStableFile';
import { processAlive } from '@/utils/process/processAlive';
import { computeHistoryHash } from './claudeSessionStore';
import { sessionValueHash } from './claudeSessionPersistence';
import { MESSAGE_NORMALIZATION_POLICY_VERSION } from './messageNormalization';

/**
 * FLUJO's checkpoint of one conversation node's ACP session: which agy session
 * already holds which part of the conversation. A checkpoint is dropped before
 * a turn prompts and saved only after the turn ended cleanly, so a turn cut by
 * a crash is never resumed (agy would call the model again on its own).
 */

const log = createLogger('backend/services/model/adapters/antigravityAcpSession');

/** Idle sessions are forgotten after a day, like Claude session checkpoints. */
export const ANTIGRAVITY_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
/** A run ends within its five-minute deadline; older locks belong to a crashed process. */
const STALE_LOCK_MS = 15 * 60 * 1000;
const SWEEP_INTERVAL_MS = 10 * 60 * 1000;
const ACP_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{7,127}$/;
const PROFILE_ID = /^(?:account|key-[a-f0-9]{24})$/;

export interface AntigravitySessionRecord {
  version: 2;
  /** The agy profile (sign-in or API key) that holds the session. */
  profileId: string;
  /** The ACP session that already holds this history. */
  acpSessionId: string;
  /** System prompt, tools, model, effort and profile the session was built with. */
  prefixHash: string;
  /** Messages the session reflects: the run input plus its transcript. */
  seenMessageCount: number;
  leadingSystemMessageCount: number;
  historyHash: string;
  updatedAt: number;
}

export interface AntigravityResume {
  acpSessionId: string;
  delta: OpenAI.ChatCompletionMessageParam[];
}

export interface AntigravitySession {
  record?: AntigravitySessionRecord;
  /** Drop the checkpoint before the session changes, so a crash starts fresh. */
  forget(): Promise<void>;
  save(record: Omit<AntigravitySessionRecord, 'version' | 'updatedAt'>): Promise<void>;
  release(): Promise<void>;
}

export function antigravitySessionsRoot(): string {
  return path.resolve(getWorkspaceDataDir(), 'db', 'antigravity-acp', 'sessions');
}

export function countLeadingSystemMessages(messages: readonly OpenAI.ChatCompletionMessageParam[]): number {
  let count = 0;
  for (const message of messages) {
    if (message.role !== 'system') break;
    count++;
  }
  return count;
}

export function antigravitySessionPrefix(value: Record<string, unknown>): string {
  return sessionValueHash({ scope: 'antigravity-acp-session-v2', normalization: MESSAGE_NORMALIZATION_POLICY_VERSION, ...value });
}

export function antigravityHistoryHash(messages: readonly OpenAI.ChatCompletionMessageParam[], leadingSystems: number): string {
  return computeHistoryHash(messages.map(message => ({ ...message })), leadingSystems);
}

/** Resume only an unchanged prefix on the same profile whose consumed history is still the start of this conversation. */
export function findAntigravityResume(
  record: AntigravitySessionRecord | undefined,
  current: { prefixHash: string; profileId: string; messages: readonly OpenAI.ChatCompletionMessageParam[]; leadingSystemMessageCount: number; now?: number },
): AntigravityResume | undefined {
  if (!record || record.prefixHash !== current.prefixHash || record.profileId !== current.profileId) return undefined;
  if (!canResumeAntigravityHistory(record, current)) return undefined;
  return { acpSessionId: record.acpSessionId, delta: current.messages.slice(record.seenMessageCount) };
}

/** True when a saved checkpoint is fresh and its history prefix matches `current.messages`. */
export function canResumeAntigravityHistory(
  record: AntigravitySessionRecord | undefined,
  current: { messages: readonly OpenAI.ChatCompletionMessageParam[]; leadingSystemMessageCount: number; now?: number },
): boolean {
  if (!record) return false;
  if ((current.now ?? Date.now()) - record.updatedAt > ANTIGRAVITY_SESSION_TTL_MS) return false;
  if (record.leadingSystemMessageCount !== current.leadingSystemMessageCount) return false;
  if (current.messages.length <= record.seenMessageCount) return false;
  return antigravityHistoryHash(current.messages.slice(0, record.seenMessageCount), current.leadingSystemMessageCount) === record.historyHash;
}

/** Read-only peek of a conversation node's saved checkpoint without acquiring its lock. */
export async function peekAntigravitySessionRecord(
  conversationId: string,
  nodeId: string,
): Promise<AntigravitySessionRecord | undefined> {
  return readRecord(path.join(antigravitySessionsRoot(), `${checkpointId(conversationId, nodeId)}.json`));
}

function checkpointId(conversationId: string, nodeId: string): string {
  return createHash('sha256').update(JSON.stringify(['antigravity-acp-session-v2', conversationId, nodeId])).digest('hex').slice(0, 40);
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** Only v2 records count; a print-mode v1 record is ignored and its node replays its conversation once. */
export function parseAntigravitySessionRecord(value: unknown): AntigravitySessionRecord | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Partial<AntigravitySessionRecord>;
  if (record.version !== 2 || typeof record.acpSessionId !== 'string' || !ACP_SESSION_ID.test(record.acpSessionId)
    || typeof record.profileId !== 'string' || !PROFILE_ID.test(record.profileId)
    || typeof record.prefixHash !== 'string' || typeof record.historyHash !== 'string'
    || !isCount(record.seenMessageCount) || !isCount(record.leadingSystemMessageCount) || !isCount(record.updatedAt)) return undefined;
  return {
    version: 2, profileId: record.profileId, acpSessionId: record.acpSessionId, prefixHash: record.prefixHash,
    seenMessageCount: record.seenMessageCount, leadingSystemMessageCount: record.leadingSystemMessageCount,
    historyHash: record.historyHash, updatedAt: record.updatedAt,
  };
}

async function readRecord(file: string): Promise<AntigravitySessionRecord | undefined> {
  try {
    return parseAntigravitySessionRecord(JSON.parse((await readStableFile(file, 64 * 1024)).toString('utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') log.warn('Ignoring an unreadable Antigravity session checkpoint');
    return undefined;
  }
}

async function writeAtomically(file: string, text: string): Promise<void> {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, text, { mode: 0o600 });
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

const runtimeSessions = globalThis as typeof globalThis & { __flujoAntigravityHeldSessions?: Set<string> };
const heldHere = runtimeSessions.__flujoAntigravityHeldSessions ??= new Set<string>();

async function lockIsStale(file: string): Promise<boolean> {
  try {
    const stat = await fs.stat(file);
    if (Date.now() - stat.mtimeMs > STALE_LOCK_MS) return true;
    const owner = JSON.parse((await readStableFile(file, 4096)).toString('utf8')) as { pid?: unknown };
    if (owner.pid === process.pid) return !heldHere.has(file);
    return !processAlive(owner.pid);
  } catch (error) {
    // A lock being written is younger than any crash; treat it as held.
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

async function tryLock(file: string): Promise<boolean> {
  if (heldHere.has(file)) return false;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await fs.open(file, 'wx', 0o600);
      try { await handle.writeFile(JSON.stringify({ pid: process.pid, at: Date.now() })); } finally { await handle.close(); }
      heldHere.add(file);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (!await lockIsStale(file)) return false;
      await fs.rm(file, { force: true });
    }
  }
  return false;
}

/**
 * Open the checkpoint of one FLUJO conversation node. Returns undefined when
 * another run holds it; the caller then sends the full history to a one-off session.
 */
export async function openAntigravitySession(conversationId: string, nodeId: string): Promise<AntigravitySession | undefined> {
  const root = antigravitySessionsRoot();
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  scheduleAntigravitySessionSweep();
  const id = checkpointId(conversationId, nodeId);
  const recordFile = path.join(root, `${id}.json`);
  const lockFile = path.join(root, `${id}.lock`);
  if (!await tryLock(lockFile)) return undefined;
  let released = false;
  try {
    const record = await readRecord(recordFile);
    return {
      record,
      forget: () => fs.rm(recordFile, { force: true }),
      save: async next => {
        if (!ACP_SESSION_ID.test(next.acpSessionId) || !PROFILE_ID.test(next.profileId)) throw new Error('Invalid Antigravity session identity.');
        await writeAtomically(recordFile, JSON.stringify({ ...next, version: 2, updatedAt: Date.now() }));
      },
      release: async () => {
        if (released) return;
        released = true;
        heldHere.delete(lockFile);
        await fs.rm(lockFile, { force: true });
      },
    };
  } catch (error) {
    heldHere.delete(lockFile);
    await fs.rm(lockFile, { force: true });
    throw error;
  }
}

async function removeIfIdle(root: string, id: string, now: number): Promise<void> {
  const lockFile = path.join(root, `${id}.lock`);
  const recordFile = path.join(root, `${id}.json`);
  const lastUse = async () => (await readRecord(recordFile))?.updatedAt
    ?? await fs.stat(recordFile).then(stat => stat.mtimeMs, () => undefined);
  const before = await lastUse();
  if (before === undefined) {
    // Only a lock is left: remove it once its owner is gone.
    if (!heldHere.has(lockFile) && await lockIsStale(lockFile)) await fs.rm(lockFile, { force: true });
    return;
  }
  if (now - before <= ANTIGRAVITY_SESSION_TTL_MS) return;
  if (!await tryLock(lockFile)) return;
  try {
    const confirmed = await lastUse();
    if (confirmed === undefined || now - confirmed <= ANTIGRAVITY_SESSION_TTL_MS) return;
    await fs.rm(recordFile, { force: true });
  } finally {
    heldHere.delete(lockFile);
    await fs.rm(lockFile, { force: true });
  }
}

/** Remove idle checkpoints and the locks of runs whose process crashed. */
export async function sweepAntigravitySessions(now = Date.now()): Promise<void> {
  const root = antigravitySessionsRoot();
  const ids = new Set((await fs.readdir(root).catch(() => []))
    .map(name => name.replace(/\.(?:json|lock)$/, ''))
    .filter(name => /^[a-f0-9]{40}$/.test(name)));
  for (const id of ids) await removeIfIdle(root, id, now);
}

let lastSweep = 0;
let sweeping: Promise<void> | undefined;
export function scheduleAntigravitySessionSweep(now = Date.now()): void {
  if (sweeping || now - lastSweep < SWEEP_INTERVAL_MS) return;
  lastSweep = now;
  sweeping = sweepAntigravitySessions(now)
    .catch(() => { log.warn('Antigravity checkpoint cleanup will retry later'); lastSweep = 0; })
    .finally(() => { sweeping = undefined; });
}

/** Test-only: let the next call sweep at once and wait for a running sweep. */
export async function _resetAntigravitySessionSweepForTests(): Promise<void> {
  await sweeping;
  lastSweep = 0;
}
