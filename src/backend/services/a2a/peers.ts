import { createHash } from 'node:crypto';
import type { A2AInvokeRequest, A2AInvokeResult, A2APeerView, A2AAgentCard, RegisterA2APeerInput } from '@/shared/types/a2a';
import type { Model } from '@/shared/types/model';
import { FILE_RECORD_ID_RULE, newRecordId } from '@/shared/recordId';
import { StorageKey } from '@/shared/types/storage';
import { A2A_MODEL_PROVIDER } from '@/shared/a2aModels';
import { modelService } from '@/backend/services/model';
import { encryptApiKey, resolveAndDecryptApiKey } from '@/backend/services/model/encryption';
import { discardTrashItem, putInTrash } from '@/backend/services/trash';
import type { TrashEntry } from '@/shared/types/trash';
import { loadItem, runInWriteChain, saveItem } from '@/utils/storage/backend';
import { agentAddress, discoverA2AAgentCard, type CardOptions } from './agentCard';
import { invokeA2AEndpoint, METHOD_NOT_FOUND, type A2ACallOptions } from './client';
import { A2ACallError, a2aRequest } from './transport';
import { placesChosen } from '../sharedValues/agreedPlaces';
import { placeOfAgent } from '@/backend/services/sharedValues/places';
import { VERSION_NOT_SUPPORTED, versionOf } from './versions';

/** An outside agent the person connected. */
export interface StoredA2APeerRecord {
  id: string;
  name: string;
  /** The address the person entered. */
  url: string;
  cardUrl: string;
  endpointUrl: string;
  /** Another address the card names, which the person agreed to. */
  confirmedOrigin?: string;
  /** The access key, encrypted. */
  authToken?: string;
  card: A2AAgentCard;
  createdAt: number;
  updatedAt: number;
  lastCheckedAt: number;
}

type StoredAgents = Record<string, StoredA2APeerRecord>;
type DiscoveryOptions = Pick<CardOptions, 'fetcher' | 'signal'>;

export class A2APeerNotFoundError extends Error {
  constructor(message = 'This outside agent is no longer connected to FLUJO. Connect it again to use it.') {
    super(message);
    this.name = 'A2APeerNotFoundError';
  }
}

const loadAgents = () => loadItem<StoredAgents>(StorageKey.A2A_AGENTS, {});

function changeAgents<T>(change: (agents: StoredAgents) => T): Promise<T> {
  return runInWriteChain(StorageKey.A2A_AGENTS, async () => {
    const agents = await loadAgents();
    const result = change(agents);
    await saveItem(StorageKey.A2A_AGENTS, agents);
    return result;
  });
}

export async function a2aPeerAuthToken(record: StoredA2APeerRecord): Promise<string | undefined> {
  if (!record.authToken) return undefined;
  const opened = await resolveAndDecryptApiKey(record.authToken, placeOfAgent(record));
  if (!opened) throw new Error(`The saved access key of ${record.name} cannot be opened. Unlock FLUJO, or enter the key again.`);
  return opened;
}

function viewOf(record: StoredA2APeerRecord, models: readonly Model[]): A2APeerView {
  const model = models.find((item) => item.id === a2aModelId(record.id));
  return {
    id: record.id,
    name: record.name,
    url: record.url,
    cardUrl: record.cardUrl,
    endpointUrl: record.endpointUrl,
    hasAuthToken: Boolean(record.authToken),
    ...(model ? { localModelId: model.id } : {}),
    card: record.card,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    lastCheckedAt: record.lastCheckedAt,
  };
}

/** The saved AI that stands for an agent, or for one skill of it. */
export function a2aModelId(peerId: string, skillId?: string): string {
  return skillId ? `a2a:${peerId}:${createHash('sha256').update(skillId).digest('hex').slice(0, 12)}` : `a2a:${peerId}`;
}

/** The saved AI that asks an agent, or one skill of it. It is made when it is not there yet. */
export async function a2aModelFor(peerId: string, skillId?: string): Promise<Model> {
  const record = await getStoredA2APeer(peerId);
  if (!record) throw new A2APeerNotFoundError();
  const skill = skillId ? record.card.skills.find((item) => item.id === skillId) : undefined;
  if (skillId && !skill) throw new A2APeerNotFoundError(`${record.name} no longer offers what was picked. Pick again.`);
  const id = a2aModelId(peerId, skillId);
  const models = await modelService.loadModels();
  const saved = models.find((model) => model.id === id);
  if (saved) return saved;
  const added = await modelService.addModel({
    id,
    name: skill?.id ?? record.name,
    displayName: skill ? `${record.name}: ${skill.name}` : record.name,
    description: (skill?.description || record.card.description).trim(),
    provider: A2A_MODEL_PROVIDER,
    adapter: A2A_MODEL_PROVIDER,
    supportsTools: false,
    ApiKey: '',
    a2a: { peerId, ...(skillId ? { skillId } : {}) },
  });
  if (added.success && added.model) return added.model;
  const madeMeanwhile = (await modelService.loadModels()).find((model) => model.id === id);
  if (madeMeanwhile) return madeMeanwhile;
  throw new Error(added.error ?? `${record.name} could not be added to your AIs.`);
}

const trimmedAddress = (url: string) => agentAddress(url).toString().replace(/\/+$/, '');

async function connect(
  id: string,
  known: StoredA2APeerRecord | undefined,
  wanted: { url: string; name?: string; authToken?: string | null; confirmedOrigin?: string },
  options: DiscoveryOptions,
): Promise<A2APeerView> {
  const url = trimmedAddress(wanted.url);
  const sameOrigin = known && new URL(known.url).origin === new URL(url).origin;
  if (known?.authToken && wanted.authToken === undefined && !sameOrigin) {
    throw new Error('This is another address. Enter the access key again, so it only goes where you want it to go.');
  }
  const typedKey = wanted.authToken === undefined ? undefined : wanted.authToken?.trim() ?? '';
  const authToken = typedKey ?? (known ? await a2aPeerAuthToken(known) : undefined);
  const confirmedOrigin = wanted.confirmedOrigin ? agentAddress(wanted.confirmedOrigin).origin : sameOrigin ? known.confirmedOrigin : undefined;
  const found = await discoverA2AAgentCard(url, { ...options, ...(authToken ? { authToken } : {}), ...(confirmedOrigin ? { confirmedOrigin } : {}) });
  const encrypted = authToken ? await encryptApiKey(authToken) : undefined;
  const now = Date.now();
  const record = await changeAgents((agents) => {
    const before = agents[id];
    if (known && !before) throw new A2APeerNotFoundError();
    return (agents[id] = {
      id,
      name: (wanted.name?.trim() || before?.name || found.card.name).slice(0, 120),
      url,
      cardUrl: found.cardUrl,
      endpointUrl: found.endpointUrl,
      ...(confirmedOrigin ? { confirmedOrigin } : {}),
      ...(encrypted ? { authToken: encrypted } : {}),
      card: found.card,
      createdAt: before?.createdAt ?? now,
      updatedAt: now,
      lastCheckedAt: now,
    });
  });
  await placesChosen({ agents: known ? [known] : [] }, { agents: [record] });
  await a2aModelFor(id);
  return viewOf(record, await modelService.loadModels());
}

/** Connects an outside agent. An address that is already connected is checked again instead of being saved twice. */
export async function registerA2APeer(input: RegisterA2APeerInput, options: DiscoveryOptions = {}): Promise<A2APeerView> {
  if (typeof input.url !== 'string' || !input.url.trim()) throw new Error('Enter the address of the agent.');
  const agents = await loadAgents();
  const url = trimmedAddress(input.url);
  const known = input.id ? agents[input.id] : Object.values(agents).find((agent) => agent.url === url);
  const id = newRecordId(input.id ?? known?.id, FILE_RECORD_ID_RULE);
  if (!id.ok) throw new Error(id.error);
  return connect(id.id, known, input, options);
}

/** Reads the agent's card again, with the changes the person made. */
export async function refreshA2APeer(
  peerId: string,
  changes: { name?: string; url?: string; authToken?: string | null; confirmedOrigin?: string } = {},
  options: DiscoveryOptions = {},
): Promise<A2APeerView> {
  const known = await getStoredA2APeer(peerId);
  if (!known) throw new A2APeerNotFoundError();
  return connect(peerId, known, { ...changes, url: changes.url?.trim() || known.url }, options);
}

export async function listA2APeers(): Promise<A2APeerView[]> {
  const [agents, models] = await Promise.all([loadAgents(), modelService.loadModels()]);
  return Object.values(agents).sort((a, b) => a.name.localeCompare(b.name)).map((agent) => viewOf(agent, models));
}

export async function getStoredA2APeer(peerId: string): Promise<StoredA2APeerRecord | null> {
  const agents = await loadAgents();
  return Object.hasOwn(agents, peerId) ? agents[peerId] : null;
}

export async function getA2APeer(peerId: string): Promise<A2APeerView | null> {
  const record = await getStoredA2APeer(peerId);
  return record ? viewOf(record, await modelService.loadModels()) : null;
}

function moveToTrash(peerId: string): Promise<TrashEntry | null> {
  return runInWriteChain(StorageKey.A2A_AGENTS, async () => {
    const agents = await loadAgents();
    if (!Object.hasOwn(agents, peerId)) return null;
    const { [peerId]: agent, ...others } = agents;
    const entry = await putInTrash({ kind: 'outside-agent', itemId: peerId, label: agent.name, payload: agent });
    try {
      await saveItem(StorageKey.A2A_AGENTS, others);
    } catch (error) {
      await discardTrashItem(entry.id);
      throw error;
    }
    return entry;
  });
}

/**
 * Puts an agent in the trash at once, and then the AIs made for it, which come back with it. An answer that is being
 * written goes on. Answers the names of AIs that could not be deleted, or null when there is no such agent.
 */
export async function deleteA2APeer(peerId: string): Promise<{ trashId: string; modelsLeft: string[] } | null> {
  const entry = await moveToTrash(peerId);
  if (!entry) return null;
  const modelsLeft: string[] = [];
  for (const model of (await modelService.loadModels()).filter((item) => item.a2a?.peerId === peerId)) {
    if (!(await modelService.deleteModel(model.id, entry.id)).success) modelsLeft.push(model.displayName ?? model.name);
  }
  return { trashId: entry.id, modelsLeft };
}

/** Connects a deleted agent again, with its access key. One that has the same id by now stays as it is. */
export async function restoreA2APeer(agent: StoredA2APeerRecord): Promise<void> {
  await changeAgents((agents) => { agents[agent.id] ??= agent; });
}

/** Whether the program of a connected agent answers at all now; any answer counts. */
export async function a2aPeerIsThere(peerId: string): Promise<boolean> {
  const peer = await getStoredA2APeer(peerId);
  if (!peer) return false;
  try {
    const response = await a2aRequest(peer.cardUrl, { method: 'GET', signal: AbortSignal.timeout(30_000) }, {});
    await response.body?.cancel();
    return true;
  } catch (error) {
    return error instanceof A2ACallError && error.failure === 'refused';
  }
}

const speaksOtherwiseNow = (error: unknown) =>
  error instanceof A2ACallError && (error.rpcCode === VERSION_NOT_SUPPORTED || error.rpcCode === METHOD_NOT_FOUND);

/**
 * Does `work` with a connected agent, called the way its card says. An agent that was updated since then may speak only
 * another version of the protocol: its card is read again, once.
 */
export async function withA2APeer<T>(peerId: string, work: (peer: StoredA2APeerRecord, options: A2ACallOptions) => Promise<T>): Promise<T> {
  const attempt = async () => {
    const peer = await getStoredA2APeer(peerId);
    if (!peer) throw new A2APeerNotFoundError();
    const authToken = await a2aPeerAuthToken(peer);
    const { card } = peer;
    const version = versionOf(card);
    const run = () => work(peer, {
      streaming: card.capabilities.streaming,
      version,
      ...(card.tenant ? { tenant: card.tenant } : {}),
      ...(authToken ? { authToken } : {}),
    });
    return { version, run };
  };
  const first = await attempt();
  try {
    return await first.run();
  } catch (error) {
    if (!speaksOtherwiseNow(error) || !await refreshA2APeer(peerId).catch(() => undefined)) throw error;
    const second = await attempt();
    if (second.version === first.version) throw error;
    return second.run();
  }
}

/** Asks a connected agent once, outside a chat. Files of the answer are only named. */
export async function invokeA2APeer(peerId: string, request: A2AInvokeRequest, options: A2ACallOptions = {}): Promise<A2AInvokeResult> {
  return withA2APeer(peerId, async (peer, callOptions) => {
    if (typeof request.message !== 'string' || !request.message.trim()) throw new Error('Write a message for the agent.');
    const { message, contextId, taskId, skillId } = request;
    const { files, ...result } = await invokeA2AEndpoint(peer.endpointUrl, { message, contextId, taskId, skillId }, { ...options, ...callOptions });
    const named = files?.map(({ bytes: _bytes, ...file }) => file);
    return { ...result, ...(named ? { files: named } : {}), peerId: peer.id, peerName: peer.name };
  });
}
