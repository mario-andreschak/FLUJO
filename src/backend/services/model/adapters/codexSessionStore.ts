import { createHash, randomUUID } from 'crypto';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import type { CodexSessionMetadata, CodexSessionCheckpoint } from '@/backend/execution/flow/types';
import { getCurrentWorkspace } from '@/utils/workspace';
import { credentialFingerprint } from '@/backend/services/statistics';
import { readCodexAuthForTransfer } from './codexAuth';
import { MESSAGE_NORMALIZATION_POLICY_VERSION } from './messageNormalization';

interface ToolFingerprint {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
  annotations?: ToolAnnotations;
}

export type StoredCodexSession = CodexSessionMetadata;

type CodexSessionObservation = Omit<CodexSessionMetadata, 'updatedAt'>;

const MAX_TRACKED_SESSIONS = 200;
const sessionsByWorkspace = new Map<string, Map<string, StoredCodexSession>>();

function sessions(): Map<string, StoredCodexSession> {
  const workspace = getCurrentWorkspace();
  let value = sessionsByWorkspace.get(workspace);
  if (!value) {
    value = new Map();
    sessionsByWorkspace.set(workspace, value);
  }
  return value;
}

export function codexSessionKey(conversationId: string, nodeId: string): string {
  return `${conversationId}::${nodeId}`;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(object[key])}`)
    .join(',')}}`;
}

/**
 * Hash every part of the persisted Codex prefix that must remain stable before
 * a thread can safely receive only the newly appended FLUJO messages.
 */
export function computeCodexPrefixHash(
  configuration: { adapter: string; provider: string; model: string; reasoningEffort?: string;
    accountScope?: string; runtimeIdentity?: string; serviceTier?: string; workingDirectory?: string; developerInstructions?: string;
    baseUrl?: string },
  systemPrompt: string | undefined,
  tools: readonly ToolFingerprint[],
): string {
  const hash = createHash('sha256');
  hash.update(stableStringify({
    ...configuration,
    projectionPolicy: MESSAGE_NORMALIZATION_POLICY_VERSION,
    systemPrompt: systemPrompt ?? '',
    tools: [...tools]
      .sort((left, right) => left.name.localeCompare(right.name))
      .map(({ name, description, inputSchema, annotations }) => ({
        name,
        description,
        inputSchema: inputSchema ?? null,
        annotations: annotations ?? null,
      })),
  }));
  return hash.digest('hex');
}

/** Stable account scope, never credentials; refresh within one account preserves resume. A key that cannot be
 * fingerprinted gets a scope of its own, so the run starts a new session instead of failing. */
export async function codexSessionAccountScope(apiKey?: string): Promise<string> {
  if (apiKey) return await credentialFingerprint(apiKey).catch(() => undefined) ?? randomUUID();
  const bytes = await readCodexAuthForTransfer();
  try {
    const auth = JSON.parse(bytes.toString('utf8')) as { tokens?: { account_id?: unknown; id_token?: unknown } };
    const account = auth.tokens?.account_id;
    if (typeof account !== 'string' || !account) {
      // Unknown identity must be conservatively scoped to the login revision.
      return createHash('sha256').update('chatgpt-revision\0').update(bytes).digest('hex');
    }
    return createHash('sha256').update('chatgpt-account\0').update(account).digest('hex');
  } finally { bytes.fill(0); }
}

export function findReusableCodexSession(
  key: string,
  prefixHash: string,
  currentMessages: readonly unknown[],
  persisted?: StoredCodexSession,
): StoredCodexSession | undefined {
  const existing = persisted ?? sessions().get(key);
  if (!existing) return undefined;
  if (existing.forkRequired) return undefined;
  if (existing.prefixHash !== prefixHash) return undefined;
  if (currentMessages.length < existing.seenMessageCount) return undefined;
  if (
    computeCodexHistoryHash(currentMessages.slice(0, existing.seenMessageCount)) !==
    existing.historyHash
  ) {
    return undefined;
  }
  return existing;
}

/** Read-only check whether a stored Codex thread (or one of its checkpoints) matches this durable history prefix. */
export function canResumeCodexHistory(
  key: string,
  currentMessages: readonly unknown[],
  persisted?: StoredCodexSession,
): boolean {
  const existing = persisted ?? sessions().get(key);
  if (!existing) return false;
  if (!existing.forkRequired
    && currentMessages.length > existing.seenMessageCount
    && computeCodexHistoryHash(currentMessages.slice(0, existing.seenMessageCount)) === existing.historyHash) {
    return true;
  }
  return completedCodexCheckpoints(existing).some(checkpoint =>
    checkpoint.seenMessageCount < currentMessages.length
    && computeCodexHistoryHash(currentMessages.slice(0, checkpoint.seenMessageCount)) === checkpoint.historyHash,
  );
}

function validCheckpoint(checkpoint: CodexSessionCheckpoint): boolean {
  return Boolean(checkpoint && typeof checkpoint.turnId === 'string' && /^[\w-]{1,256}$/.test(checkpoint.turnId)
    && /^[a-f0-9]{64}$/.test(checkpoint.historyHash)
    && Number.isSafeInteger(checkpoint.seenMessageCount) && checkpoint.seenMessageCount > 0
    && Number.isSafeInteger(checkpoint.totalUsage?.input_tokens) && checkpoint.totalUsage.input_tokens! >= 0
    && Number.isSafeInteger(checkpoint.totalUsage?.output_tokens) && checkpoint.totalUsage.output_tokens! >= 0);
}

export function completedCodexCheckpoints(session: StoredCodexSession | undefined): CodexSessionCheckpoint[] {
  return Array.isArray(session?.checkpoints) && session.checkpoints.length <= 32
    ? session.checkpoints.filter(validCheckpoint) : [];
}

/** Never fork an incompatible account/runtime/policy or an unproven history prefix. */
export function findForkableCodexSession(key: string, prefixHash: string, currentMessages: readonly unknown[], persisted?: StoredCodexSession) {
  const existing = persisted ?? sessions().get(key);
  if (!existing || existing.prefixHash !== prefixHash || !Array.isArray(existing.checkpoints) || existing.checkpoints.length > 32) return undefined;
  if (!existing.forkRequired && currentMessages.length >= existing.seenMessageCount
    && computeCodexHistoryHash(currentMessages.slice(0, existing.seenMessageCount)) === existing.historyHash) return undefined;
  for (const checkpoint of completedCodexCheckpoints(existing).reverse()) {
    if (validCheckpoint(checkpoint) && checkpoint.seenMessageCount < currentMessages.length
      && computeCodexHistoryHash(currentMessages.slice(0, checkpoint.seenMessageCount)) === checkpoint.historyHash) {
      return { session: existing, checkpoint };
    }
  }
  return undefined;
}

/** Preserve only sessions that can prove a completed native boundary after restore. */
export function requestCodexSessionFork(existing: Record<string, StoredCodexSession> | undefined): Record<string, StoredCodexSession> | undefined {
  const candidates = Object.entries(existing ?? {}).filter(([, session]) => session && Array.isArray(session.checkpoints)
    && session.checkpoints.length <= 32 && session.checkpoints.some(validCheckpoint))
    .map(([nodeId, session]) => [nodeId, { ...session, forkRequired: true }]);
  return candidates.length ? Object.fromEntries(candidates) : undefined;
}

function normalizeMessage(message: unknown): Record<string, unknown> {
  if (!message || typeof message !== 'object') return { value: message };
  const source = message as Record<string, unknown>;
  const normalized: Record<string, unknown> = {};
  for (const key of [
    'role',
    'content',
    'name',
    'tool_call_id',
    'tool_calls',
    'function_call',
    'refusal',
  ]) {
    if (source[key] !== undefined) normalized[key] = source[key];
  }
  return normalized;
}

/** Hash the provider-visible conversation prefix, excluding FLUJO persistence metadata. */
export function computeCodexHistoryHash(messages: readonly unknown[]): string {
  return createHash('sha256')
    .update(stableStringify(messages.map(normalizeMessage)))
    .digest('hex');
}

export function recordCodexSession(key: string, observation: CodexSessionObservation): StoredCodexSession {
  const store = sessions();
  store.delete(key);
  if (store.size >= MAX_TRACKED_SESSIONS) {
    const oldest = store.keys().next();
    if (!oldest.done) store.delete(oldest.value);
  }
  const stored = { ...observation, updatedAt: Date.now() };
  store.set(key, stored);
  return stored;
}

export function invalidateCodexSession(key: string): void {
  sessions().delete(key);
}

/** Test seam. */
export function _clearCodexSessionsForTests(): void {
  sessions().clear();
}
