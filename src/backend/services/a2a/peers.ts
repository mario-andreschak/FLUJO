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
  const models = await modelService.loadModels();
  const existing = models.find((m) => m.id === modelId);
  const skillSummary = record.card.skills.length
    ? ` Skills: ${record.card.skills.map((s) => s.name).slice(0, 5).join(', ')}.`
    : '';
  const model: Model = {
    ...(existing ?? {}),
    id: modelId,
    name: record.card.skills[0]?.id ?? record.id,
    displayName: `${record.name} (A2A)`,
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

export async function registerA2APeer(
  input: RegisterA2APeerInput,
  clientOptions: A2AClientOptions = {},
): Promise<A2APeerView> {
  const resolvedId = newRecordId(input.id, FILE_RECORD_ID_RULE);
  if (!resolvedId.ok) {
    throw new Error(resolvedId.error);
  }
  if (typeof input.url !== 'string' || !input.url.trim()) {
    throw new Error('url is required to register an A2A agent.');
  }

  const peerId = resolvedId.id;
  const existing = await loadCollectionItem<StoredA2APeerRecord | null>(
    A2A_PEERS_COLLECTION,
    peerId,
    null,
  );

  const authToken =
    input.authToken !== undefined
      ? input.authToken.trim() || undefined
      : existing?.authToken;

  const discovered = await discoverA2AAgentCard(input.url.trim(), {
    ...clientOptions,
    authToken,
  });

  const now = Date.now();
  const displayName = (input.name?.trim() || discovered.card.name || peerId).slice(0, 120);
  const makeModel = input.makeUsableAsModel !== false;
  const relayToken = makeModel
    ? `${A2A_RELAY_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`
    : undefined;

  const record: StoredA2APeerRecord = {
    id: peerId,
    name: displayName,
    url: input.url.trim(),
    cardUrl: discovered.cardUrl,
    endpointUrl: discovered.endpointUrl,
    ...(authToken ? { authToken } : {}),
    ...(relayToken
      ? { relayTokenHash: hashToken(relayToken) }
      : existing?.relayTokenHash
        ? { relayTokenHash: existing.relayTokenHash }
        : {}),
    card: discovered.card,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    lastCheckedAt: now,
  };

  if (relayToken) {
    record.localModelId = await syncPeerLoopbackModel(record, relayToken);
  } else if (existing?.localModelId) {
    record.localModelId = existing.localModelId;
  }

  await saveCollectionItem(A2A_PEERS_COLLECTION, peerId, record);
  return toA2APeerView(record);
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

export async function refreshA2APeer(
  peerId: string,
  updates: { name?: string; url?: string; authToken?: string | null } = {},
  clientOptions: A2AClientOptions = {},
): Promise<A2APeerView> {
  const existing = await getStoredA2APeer(peerId);
  if (!existing) throw new Error(`A2A peer "${peerId}" was not found.`);

  const nextUrl = updates.url?.trim() || existing.url;
  const nextAuth =
    updates.authToken === null
      ? undefined
      : updates.authToken !== undefined
        ? updates.authToken.trim() || undefined
        : existing.authToken;

  const discovered = await discoverA2AAgentCard(nextUrl, {
    ...clientOptions,
    authToken: nextAuth,
  });

  const relayToken = `${A2A_RELAY_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
  const updated: StoredA2APeerRecord = {
    ...existing,
    name: (updates.name?.trim() || existing.name || discovered.card.name).slice(0, 120),
    url: nextUrl,
    cardUrl: discovered.cardUrl,
    endpointUrl: discovered.endpointUrl,
    authToken: nextAuth,
    relayTokenHash: hashToken(relayToken),
    card: discovered.card,
    updatedAt: Date.now(),
    lastCheckedAt: Date.now(),
    lastError: undefined,
  };
  updated.localModelId = await syncPeerLoopbackModel(updated, relayToken);
  await saveCollectionItem(A2A_PEERS_COLLECTION, peerId, updated);
  return toA2APeerView(updated);
}

export async function deleteA2APeer(peerId: string): Promise<boolean> {
  const existing = await getStoredA2APeer(peerId);
  if (!existing) return false;
  if (existing.localModelId) {
    await modelService.deleteModel(existing.localModelId).catch(() => undefined);
  }
  await deleteCollectionItem(A2A_PEERS_COLLECTION, peerId);
  return true;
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
      authToken: peer.authToken,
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
    const expected = Buffer.from(peer.relayTokenHash, 'hex');
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      throw new Error('A2A relay token mismatch.');
    }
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
  const workspace = decodeURIComponent(match[1]);
  const peerId = decodeURIComponent(match[2]);
  try {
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
