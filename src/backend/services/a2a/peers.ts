import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { FILE_RECORD_ID_RULE, newRecordId } from '@/shared/recordId';
import type {
  A2AAgentCard,
  A2AInvokeRequest,
  A2AInvokeResult,
  A2APeerView,
  RegisterA2APeerInput,
} from '@/shared/types/a2a';
import type { Model } from '@/shared/types/model';
import { modelService } from '@/backend/services/model';
import { loadStoredModels } from '@/backend/services/model/storedModels';
import { encryptApiKey, resolveAndDecryptApiKey } from '@/backend/services/model/encryption';
import { isFleetLoopbackRequest } from '@/backend/services/fleet/internalAuth';
import { localOrigin } from '@/backend/services/fleet/localOrigin';
import {
  assertSafeCollectionId,
  deleteCollectionItem,
  listCollectionItems,
  loadCollectionItem,
  saveCollectionItem,
} from '@/utils/storage/backend';
import {
  getCurrentWorkspace,
  normalizeWorkspaceName,
  runWithWorkspace,
  workspaceExists,
} from '@/utils/workspace';
import { discoverA2AAgentCard, invokeA2AEndpoint, type A2AClientOptions } from './client';

export const A2A_PEERS_COLLECTION = 'a2a_peers';
export const A2A_RELAY_TOKEN_PREFIX = 'flujo-a2a-relay-';

export interface StoredA2APeerRecord {
  id: string;
  name: string;
  url: string;
  cardUrl: string;
  endpointUrl: string;
  authToken?: string;
  relayTokenHash?: string;
  relayTokenHashes?: string[];
  usableAsModel?: boolean;
  localModelId?: string;
  card: A2AAgentCard;
  createdAt: number;
  updatedAt: number;
  lastCheckedAt: number;
  lastError?: string;
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function bearerOf(request: Request): string {
  return /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1] ?? '';
}

export async function a2aPeerAuthToken(record: StoredA2APeerRecord): Promise<string | undefined> {
  if (!record.authToken) return undefined;
  const decrypted = await resolveAndDecryptApiKey(record.authToken);
  if (!decrypted) throw new Error('The saved A2A bearer token could not be opened. Unlock the workspace and try again.');
  return decrypted;
}

async function existingRelayToken(record: StoredA2APeerRecord | null): Promise<string | undefined> {
  if (!record?.localModelId) return undefined;
  const model = (await loadStoredModels()).models.find((item) => item.id === record.localModelId);
  if (!model?.ApiKey) return undefined;
  const token = await resolveAndDecryptApiKey(model.ApiKey);
  if (!token) throw new Error('The saved A2A relay token could not be opened. Unlock the workspace and try again.');
  return token;
}

function originOf(url: string): string {
  return new URL(url).origin;
}

const PEER_MUTATION_WAIT_MS = 30_000;
interface A2APeerMutationGlobals { __flujoA2APeerMutationTail?: Promise<void> }
const peerMutationGlobals = globalThis as typeof globalThis & A2APeerMutationGlobals;

async function withA2APeerMutation<T>(work: () => Promise<T>): Promise<T> {
  const before = (peerMutationGlobals.__flujoA2APeerMutationTail ?? Promise.resolve()).catch(() => undefined);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  peerMutationGlobals.__flujoA2APeerMutationTail = before.then(() => gate);
  let acquired = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      before,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error('Another A2A peer change is still finishing. Try again in a moment.')),
          PEER_MUTATION_WAIT_MS,
        );
      }),
    ]);
    acquired = true;
    return await work();
  } finally {
    if (timeout) clearTimeout(timeout);
    if (acquired) release();
    else void before.finally(release);
  }
}

function distinctModelDisplayName(
  wanted: string,
  modelId: string,
  peerId: string,
  models: readonly Model[],
): string {
  const taken = (candidate: string) => models.some(
    (model) => model.id !== modelId
      && model.displayName?.trim().toLowerCase() === candidate.toLowerCase(),
  );
  return taken(wanted) ? `${wanted} (${peerId})` : wanted;
}

async function restoreModel(previous: Model | undefined, modelId: string): Promise<void> {
  if (previous) {
    const exists = (await loadStoredModels()).models.some((model) => model.id === previous.id);
    const restored = exists
      ? await modelService.updateModel(previous)
      : await modelService.addModel(previous);
    if (!restored.success) throw new Error(restored.error ?? 'The previous A2A relay model could not be restored.');
    return;
  }
  const exists = (await loadStoredModels()).models.some((model) => model.id === modelId);
  if (!exists) return;
  const removed = await modelService.deleteModel(modelId);
  if (!removed.success) throw new Error(removed.error ?? 'The incomplete A2A relay model could not be removed.');
}

function rollbackError(original: unknown, rollback: unknown): Error {
  const first = original instanceof Error ? original.message : String(original);
  const second = rollback instanceof Error ? rollback.message : String(rollback);
  return new Error(`${first} The previous peer/model pair could not be restored: ${second}`);
}

async function stageRelayTokenChange(
  existing: StoredA2APeerRecord | null,
  next: StoredA2APeerRecord,
): Promise<boolean> {
  if (!next.relayTokenHash) return false;
  const accepted = [
    existing?.relayTokenHash,
    ...(existing?.relayTokenHashes ?? []),
  ].filter((hash): hash is string => Boolean(hash));
  if (accepted.includes(next.relayTokenHash)) return false;
  await saveCollectionItem(A2A_PEERS_COLLECTION, next.id, {
    ...next,
    relayTokenHash: existing?.relayTokenHash ?? next.relayTokenHash,
    relayTokenHashes: [...new Set([...accepted, next.relayTokenHash])],
  });
  return true;
}

async function restorePeerRecord(
  peerId: string,
  previous: StoredA2APeerRecord | null,
): Promise<void> {
  if (previous) {
    await saveCollectionItem(A2A_PEERS_COLLECTION, peerId, previous);
  } else {
    await deleteCollectionItem(A2A_PEERS_COLLECTION, peerId);
  }
}

export function a2aModelIdForPeer(peerId: string): string {
  return `a2a:${peerId}`;
}

export function a2aRelayBaseUrl(workspace: string, peerId: string): string {
  return `${localOrigin()}/api/a2a/relay/${encodeURIComponent(workspace)}/${encodeURIComponent(peerId)}/v1`;
}

export function toA2APeerView(record: StoredA2APeerRecord): A2APeerView {
  return {
    id: record.id,
    name: record.name,
    url: record.url,
    cardUrl: record.cardUrl,
    endpointUrl: record.endpointUrl,
    hasAuthToken: Boolean(record.authToken),
    ...(record.localModelId ? { localModelId: record.localModelId } : {}),
    card: record.card,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    lastCheckedAt: record.lastCheckedAt,
    ...(record.lastError ? { lastError: record.lastError } : {}),
  };
}

async function syncPeerLoopbackModel(
  record: StoredA2APeerRecord,
  relayToken: string,
): Promise<string> {
  const workspace = getCurrentWorkspace();
  const modelId = a2aModelIdForPeer(record.id);
  const models = (await loadStoredModels()).models;
  const existing = models.find((m) => m.id === modelId);
  const skillSummary = record.card.skills.length
    ? ` Skills: ${record.card.skills.map((s) => s.name).slice(0, 5).join(', ')}.`
    : '';
  const model: Model = {
    ...(existing ?? {}),
    id: modelId,
    name: record.card.skills[0]?.id ?? record.id,
    displayName: existing?.displayName?.trim() || distinctModelDisplayName(
      `${record.name} (A2A)`,
      modelId,
      record.id,
      models,
    ),
    description: `A2A agent at ${record.endpointUrl}.${skillSummary}`.trim(),
    provider: 'openai',
    adapter: 'openai',
    baseUrl: a2aRelayBaseUrl(workspace, record.id),
    ApiKey: relayToken,
  };
  const saved = existing ? await modelService.updateModel(model) : await modelService.addModel(model);
  if (!saved.success) {
    throw new Error(saved.error ?? 'Failed to register local model relay for A2A agent.');
  }
  return modelId;
}

async function registerA2APeerUnlocked(
  input: RegisterA2APeerInput,
  clientOptions: A2AClientOptions,
): Promise<A2APeerView> {
  if (typeof input.url !== 'string' || !input.url.trim()) {
    throw new Error('url is required to register an A2A agent.');
  }
  const normalizedInputUrl = input.url.trim().replace(/\/+$/, '');
  const existingByUrl = input.id
    ? undefined
    : (await listCollectionItems<StoredA2APeerRecord>(A2A_PEERS_COLLECTION)).find(
        (item) => item?.url?.trim().replace(/\/+$/, '') === normalizedInputUrl,
      );
  const resolvedId = newRecordId(input.id ?? existingByUrl?.id, FILE_RECORD_ID_RULE);
  if (!resolvedId.ok) {
    throw new Error(resolvedId.error);
  }

  const peerId = resolvedId.id;
  const existing = await loadCollectionItem<StoredA2APeerRecord | null>(
    A2A_PEERS_COLLECTION,
    peerId,
    null,
  );

  if (
    existing?.authToken
    && input.authToken === undefined
    && originOf(normalizedInputUrl) !== originOf(existing.url)
  ) {
    throw new Error('Enter the A2A bearer token again when changing the peer to another origin.');
  }
  const authToken = input.authToken !== undefined
    ? input.authToken.trim() || undefined
    : existing
      ? await a2aPeerAuthToken(existing)
      : undefined;

  const discovered = await discoverA2AAgentCard(input.url.trim(), {
    ...clientOptions,
    authToken,
  });

  const now = Date.now();
  const displayName = (input.name?.trim() || existing?.name || discovered.card.name || peerId).slice(0, 120);
  const makeModel = input.makeUsableAsModel ?? existing?.usableAsModel ?? (Boolean(existing?.localModelId) || !existing);
  const relayToken = makeModel
    ? await existingRelayToken(existing) ?? `${A2A_RELAY_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`
    : undefined;

  const record: StoredA2APeerRecord = {
    id: peerId,
    name: displayName,
    url: normalizedInputUrl,
    cardUrl: discovered.cardUrl,
    endpointUrl: discovered.endpointUrl,
    ...(authToken ? { authToken: await encryptApiKey(authToken) } : {}),
    ...(relayToken ? { relayTokenHash: hashToken(relayToken) } : {}),
    usableAsModel: makeModel,
    card: discovered.card,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    lastCheckedAt: now,
  };

  const modelsBefore = (await loadStoredModels()).models;
  const previousModel = modelsBefore.find((model) => model.id === a2aModelIdForPeer(peerId));
  let staged = false;
  try {
    staged = await stageRelayTokenChange(existing, record);
    if (relayToken) {
      record.localModelId = await syncPeerLoopbackModel(record, relayToken);
    } else if (existing?.localModelId && previousModel) {
      const removed = await modelService.deleteModel(existing.localModelId);
      if (!removed.success) throw new Error(removed.error ?? 'Failed to remove the A2A relay model.');
    }
    await saveCollectionItem(A2A_PEERS_COLLECTION, peerId, record);
  } catch (error) {
    try {
      await restoreModel(previousModel, a2aModelIdForPeer(peerId));
      if (staged) await restorePeerRecord(peerId, existing);
    } catch (rollback) {
      throw rollbackError(error, rollback);
    }
    throw error;
  }
  return toA2APeerView(record);
}

export function registerA2APeer(
  input: RegisterA2APeerInput,
  clientOptions: A2AClientOptions = {},
): Promise<A2APeerView> {
  return withA2APeerMutation(() => registerA2APeerUnlocked(input, clientOptions));
}

export async function listA2APeers(): Promise<A2APeerView[]> {
  const records = await listCollectionItems<StoredA2APeerRecord>(A2A_PEERS_COLLECTION);
  return records
    .filter((item): item is StoredA2APeerRecord => Boolean(item && typeof item.id === 'string' && item.card))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(toA2APeerView);
}

export async function getStoredA2APeer(peerId: string): Promise<StoredA2APeerRecord | null> {
  if (typeof peerId !== 'string' || !peerId.trim()) return null;
  try {
    assertSafeCollectionId(peerId);
  } catch {
    return null;
  }
  return loadCollectionItem<StoredA2APeerRecord | null>(A2A_PEERS_COLLECTION, peerId, null);
}

export async function getA2APeer(peerId: string): Promise<A2APeerView | null> {
  const record = await getStoredA2APeer(peerId);
  return record ? toA2APeerView(record) : null;
}

async function refreshA2APeerUnlocked(
  peerId: string,
  updates: { name?: string; url?: string; authToken?: string | null },
  clientOptions: A2AClientOptions,
): Promise<A2APeerView> {
  const existing = await getStoredA2APeer(peerId);
  if (!existing) throw new Error(`A2A peer "${peerId}" was not found.`);

  const nextUrl = updates.url?.trim() || existing.url;
  if (
    existing.authToken
    && updates.authToken === undefined
    && originOf(nextUrl) !== originOf(existing.url)
  ) {
    throw new Error('Enter the A2A bearer token again when changing the peer to another origin.');
  }
  const nextAuth = updates.authToken === null
    ? undefined
    : updates.authToken !== undefined
      ? updates.authToken.trim() || undefined
      : await a2aPeerAuthToken(existing);

  const discovered = await discoverA2AAgentCard(nextUrl, {
    ...clientOptions,
    authToken: nextAuth,
  });

  const makeModel = existing.usableAsModel ?? Boolean(existing.localModelId);
  const relayToken = makeModel
    ? await existingRelayToken(existing) ?? `${A2A_RELAY_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`
    : undefined;
  const updated: StoredA2APeerRecord = {
    ...existing,
    name: (updates.name?.trim() || existing.name || discovered.card.name).slice(0, 120),
    url: nextUrl,
    cardUrl: discovered.cardUrl,
    endpointUrl: discovered.endpointUrl,
    authToken: nextAuth ? await encryptApiKey(nextAuth) : undefined,
    usableAsModel: makeModel,
    ...(relayToken ? { relayTokenHash: hashToken(relayToken) } : {}),
    relayTokenHashes: undefined,
    card: discovered.card,
    updatedAt: Date.now(),
    lastCheckedAt: Date.now(),
    lastError: undefined,
  };
  const previousModel = existing.localModelId
    ? (await loadStoredModels()).models.find((model) => model.id === existing.localModelId)
    : undefined;
  let staged = false;
  try {
    staged = await stageRelayTokenChange(existing, updated);
    if (relayToken) updated.localModelId = await syncPeerLoopbackModel(updated, relayToken);
    await saveCollectionItem(A2A_PEERS_COLLECTION, peerId, updated);
    return toA2APeerView(updated);
  } catch (error) {
    try {
      await restoreModel(previousModel, a2aModelIdForPeer(peerId));
      if (staged) await restorePeerRecord(peerId, existing);
    } catch (rollback) {
      throw rollbackError(error, rollback);
    }
    throw error;
  }
}

export function refreshA2APeer(
  peerId: string,
  updates: { name?: string; url?: string; authToken?: string | null } = {},
  clientOptions: A2AClientOptions = {},
): Promise<A2APeerView> {
  return withA2APeerMutation(() => refreshA2APeerUnlocked(peerId, updates, clientOptions));
}

async function deleteA2APeerUnlocked(peerId: string): Promise<boolean> {
  const existing = await getStoredA2APeer(peerId);
  if (!existing) return false;
  const previousModel = existing.localModelId
    ? (await loadStoredModels()).models.find((model) => model.id === existing.localModelId)
    : undefined;
  if (existing.localModelId && previousModel) {
    const removed = await modelService.deleteModel(existing.localModelId);
    if (!removed.success) throw new Error(removed.error ?? 'The A2A relay model is still in use and could not be removed.');
  }
  try {
    await deleteCollectionItem(A2A_PEERS_COLLECTION, peerId);
  } catch (error) {
    if (previousModel) {
      const restored = await modelService.addModel(previousModel);
      if (!restored.success) throw rollbackError(error, restored.error ?? 'The relay model could not be restored.');
    }
    throw error;
  }
  return true;
}

export function deleteA2APeer(peerId: string): Promise<boolean> {
  return withA2APeerMutation(() => deleteA2APeerUnlocked(peerId));
}

export async function invokeA2APeer(
  peerId: string,
  request: A2AInvokeRequest,
  clientOptions: A2AClientOptions = {},
): Promise<A2AInvokeResult> {
  const peer = await getStoredA2APeer(peerId);
  if (!peer) throw new Error(`A2A peer "${peerId}" was not found.`);
  if (typeof request.message !== 'string' || !request.message.trim()) {
    throw new Error('message is required.');
  }
  const timeoutMs =
    request.timeoutSeconds !== undefined
      ? Math.min(3600, Math.max(5, Math.round(request.timeoutSeconds))) * 1000
      : clientOptions.timeoutMs;

  const result = await invokeA2AEndpoint(
    peer.endpointUrl,
    {
      message: request.message,
      contextId: request.contextId,
      taskId: request.taskId,
      skillId: request.skillId,
    },
    {
      ...clientOptions,
      authToken: await a2aPeerAuthToken(peer),
      ...(timeoutMs ? { timeoutMs } : {}),
    },
  );
  return {
    ...result,
    peerId: peer.id,
    peerName: peer.name,
  };
}

const A2A_RELAY_ROUTE = /^\/api\/a2a\/relay\/([^/]+)\/([^/]+)\/v1\/(?:models|chat\/completions)$/;

export type A2ARelayCheck =
  | { kind: 'none' }
  | { kind: 'relay'; workspace: string; peerId: string }
  | { kind: 'refused'; response: Response };

export async function assertA2ARelayToken(
  request: Request,
  workspace: string,
  peerId: string,
): Promise<StoredA2APeerRecord> {
  const token = bearerOf(request);
  if (!token.startsWith(A2A_RELAY_TOKEN_PREFIX)) {
    throw new Error('Invalid A2A relay token.');
  }
  if (!isFleetLoopbackRequest(request)) {
    throw new Error('The A2A loopback relay only accepts local FLUJO calls.');
  }
  const normalizedWs = normalizeWorkspaceName(workspace);
  if (!(await workspaceExists(normalizedWs))) {
    throw new Error('Workspace not found for A2A relay.');
  }
  return runWithWorkspace(normalizedWs, async () => {
    const peer = await getStoredA2APeer(peerId);
    if (!peer?.relayTokenHash) {
      throw new Error('A2A peer relay is not configured.');
    }
    const provided = Buffer.from(hashToken(token), 'hex');
    const accepted = [peer.relayTokenHash, ...(peer.relayTokenHashes ?? [])];
    const matches = accepted.some((hash) => {
      const expected = Buffer.from(hash, 'hex');
      return provided.length === expected.length && timingSafeEqual(provided, expected);
    });
    if (!matches) throw new Error('A2A relay token mismatch.');
    return peer;
  });
}

export async function checkA2ARelayRequest(request: Request): Promise<A2ARelayCheck> {
  let pathname: string;
  try {
    pathname = new URL(request.url).pathname;
  } catch {
    return { kind: 'none' };
  }
  const match = A2A_RELAY_ROUTE.exec(pathname);
  if (!match || !bearerOf(request).startsWith(A2A_RELAY_TOKEN_PREFIX)) {
    return { kind: 'none' };
  }
  try {
    const workspace = decodeURIComponent(match[1]);
    const peerId = decodeURIComponent(match[2]);
    await assertA2ARelayToken(request, workspace, peerId);
    return { kind: 'relay', workspace, peerId };
  } catch (error) {
    return {
      kind: 'refused',
      response: Response.json(
        { error: error instanceof Error ? error.message : 'Forbidden A2A relay call.' },
        { status: 403, headers: { 'cache-control': 'no-store' } },
      ),
    };
  }
}
