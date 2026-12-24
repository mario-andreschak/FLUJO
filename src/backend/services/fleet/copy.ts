import type {
  FleetCopyableSettings, FleetCopyItem, FleetCopyItemKind, FleetCopyRequest, FleetCopyResult, FleetCopyResultItem, FleetTransferItem,
} from '@/shared/types/fleet';
import type { Model } from '@/shared/types/model';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { collectFlowReferences } from '@/shared/types/package/package.serialize';
import { stepModelIds } from '@/utils/shared/flowModelBoundary';
import { settingsToSave } from '@/shared/config/savedSettings';
import { StorageKey } from '@/shared/types/storage';
import { loadItem } from '@/utils/storage/backend';
import { flowService } from '@/backend/services/flow';
import { getPersona, listPersonas } from '@/backend/services/enduringAgents/store';
import { readPersonaCopy, readPersonaMemories, type PersonaCopy, type PersonaMemoryCopy } from '@/backend/services/enduringAgents/personaCopy';
import { modelService } from '@/backend/services/model';
import { mcpService } from '@/backend/services/mcp';
import type { Flow } from '@/shared/types/flow';
import { fleetJson } from './client';
import { FleetError, fleetProblem, problemFrom } from './errors';
import { noteDescriptionChanged } from './describeFreshness';
import { recordFleetEvent } from './events';
import { getLink } from './links';
import { askToSendKeys } from './agentCopy';
import { idByName, type Named } from './byName';
import { shapeFlow, shapeModel, shapeServer, type Shaped } from './copyShape';
import { envelopeOf, readCodexLogin } from './codexLogin';
import { noteLoginCopied, readRoamingState } from './loginRoaming';
import { receivePath } from './routes';
import { CLAUDE_LOGIN_NOTICE, COPYABLE_SETTINGS } from './copyRules';

export { CLAUDE_LOGIN_NOTICE, COPYABLE_SETTINGS };

/**
 * Copy models, tool servers, agents, settings and logins to a linked machine (#1887).
 *
 * The items are read from this FLUJO's own stores (in the workspace of the request), shaped by `copyShape.ts` and
 * sent with `POST /api/fleet/receive`. What a picked agent or model needs (its models, tool servers and the
 * agents it calls) is added on its own and named in the result, so an agent never arrives without its parts.
 */

/** A copy goes over in parts of this many items, so any number of them arrives. */
const ITEMS_PER_REQUEST = 100;
const RECEIVE_TIMEOUT_MS = 120_000;
const KINDS: readonly FleetCopyItemKind[] = ['model', 'mcp-server', 'flow', 'persona', 'login', 'setting'];

const ORDER: Record<FleetCopyItemKind, number> = { setting: 0, login: 1, model: 2, 'mcp-server': 3, flow: 4, persona: 5 };

const keyOf = (item: FleetCopyItem) => `${item.kind}:${item.id}`;

export function validateCopyRequest(value: unknown): FleetCopyRequest {
  const body = value as Partial<FleetCopyRequest> | null;
  if (!body || !Array.isArray(body.items) || body.items.length === 0) {
    throw FleetError.of('INVALID_REQUEST', 'Pick at least one thing to copy.');
  }
  const items: FleetCopyItem[] = [];
  for (const raw of body.items as unknown[]) {
    const item = raw as Partial<FleetCopyItem> | null;
    if (!item || !KINDS.includes(item.kind as FleetCopyItemKind) || typeof item.id !== 'string' || !item.id || item.id.length > 256) {
      throw FleetError.of('INVALID_REQUEST', 'Each item needs a kind (model, mcp-server, flow, persona, login or setting) and an id.');
    }
    items.push({ kind: item.kind as FleetCopyItemKind, id: item.id });
  }
  const run = body.agent && typeof body.agent.run === 'string' ? { run: body.agent.run } : {};
  return {
    items, withSecrets: body.withSecrets === true,
    ...(body.withMemories === false ? { withMemories: false } : {}), ...(body.agent ? { agent: run } : {}),
  };
}

interface Catalog {
  models: Model[];
  servers: MCPServerConfig[];
}

async function readCatalog(): Promise<Catalog> {
  const [models, servers] = await Promise.all([modelService.loadModels(), mcpService.loadServerConfigs()]);
  if (!Array.isArray(servers)) {
    throw FleetError.of('INTERNAL', 'FLUJO could not read its tool servers.', { detail: servers.error, action: 'Try again in a moment.' });
  }
  return { models, servers };
}

/** A part of a Persona on its way; its memories come in batches, each in an item of its own. */
export interface FleetPersonaPart {
  persona?: PersonaCopy;
  memory?: PersonaMemoryCopy;
}

/** What an agent named, by id. */
async function itemsByName(items: readonly FleetCopyItem[], catalog: Catalog): Promise<FleetCopyItem[]> {
  const named: Partial<Record<FleetCopyItemKind, Named[]>> = {
    model: catalog.models.map(model => ({ id: model.id, names: [model.displayName, model.name] })),
    'mcp-server': catalog.servers.map(server => ({ id: server.name, names: [server.name] })),
    flow: (await flowService.loadFlows()).filter(flow => !flow.personaOwnership).map(flow => ({ id: flow.id, names: [flow.name] })),
    persona: (await listPersonas()).map(persona => ({ id: persona.id, names: [persona.name] })),
  };
  return items.map(({ kind, id }) => ({ kind, id: named[kind] ? idByName(kind, id, named[kind]) : id }));
}

function failed(item: FleetCopyItem, problem: ReturnType<typeof fleetProblem>, neededBy?: FleetCopyItem): FleetCopyResultItem {
  return { item, ok: false, problem, ...(neededBy ? { neededBy } : {}) };
}

export interface Gathered {
  items: FleetTransferItem[];
  failures: FleetCopyResultItem[];
}

/** Reads and shapes every picked item and what it needs. Exported for tests. */
export async function gatherCopy(request: FleetCopyRequest): Promise<Gathered> {
  const catalog = await readCatalog();
  const picked = request.agent ? await itemsByName(request.items, catalog) : request.items;
  const queue: Array<{ item: FleetCopyItem; neededBy?: FleetCopyItem }> = picked.map(item => ({ item }));
  const seen = new Set<string>();
  const items: FleetTransferItem[] = [];
  const failures: FleetCopyResultItem[] = [];
  const need = (item: FleetCopyItem, neededBy: FleetCopyItem) => {
    if (!seen.has(keyOf(item))) queue.push({ item, neededBy });
  };

  while (queue.length > 0) {
    const { item, neededBy } = queue.shift()!;
    if (seen.has(keyOf(item))) continue;
    seen.add(keyOf(item));
    try {
      const parts = [await gatherOne(item, request, catalog, need)].flat();
      items.push(...parts.map(part => ({ ...part, ...(neededBy ? { neededBy } : {}) })));
    } catch (error) {
      failures.push(failed(item, problemFrom(error), neededBy));
    }
  }
  items.sort((a, b) => ORDER[a.item.kind] - ORDER[b.item.kind]
    || Number(Boolean((a.data as Model | null)?.fallbackPolicy)) - Number(Boolean((b.data as Model | null)?.fallbackPolicy)));
  return { items, failures };
}

type Need = (item: FleetCopyItem, neededBy: FleetCopyItem) => void;

async function gatherOne(
  item: FleetCopyItem, { withSecrets, withMemories }: FleetCopyRequest, catalog: Catalog, need: Need,
): Promise<FleetTransferItem | FleetTransferItem[]> {
  switch (item.kind) {
    case 'model': return gatherModel(item, withSecrets, catalog, need);
    case 'mcp-server': return gatherServer(item, withSecrets, catalog, need);
    case 'flow': return gatherFlow(item, need);
    case 'setting': return gatherSetting(item);
    case 'login': return gatherLogin(item, withSecrets, catalog);
    case 'persona': return gatherPersona(item, withMemories !== false, need);
  }
}

function findModel(id: string, catalog: Catalog): Model {
  const model = catalog.models.find(candidate => candidate.id === id);
  if (!model) throw FleetError.of('INVALID_REQUEST', 'This model does not exist (any more).', { detail: id });
  return model;
}

function shapedItem(item: FleetCopyItem, name: string, { data, secrets, leftOut }: Shaped<unknown>): FleetTransferItem {
  return {
    item, name, data, carriesSecrets: secrets.length > 0,
    ...(secrets.length ? { secrets } : {}), ...(leftOut.length ? { leftOut } : {}),
  };
}

async function gatherModel(item: FleetCopyItem, withSecrets: boolean, catalog: Catalog, need: Need): Promise<FleetTransferItem> {
  const model = findModel(item.id, catalog);
  const shaped = await shapeModel(model, withSecrets);
  for (const member of model.fallbackPolicy?.modelIds ?? []) need({ kind: 'model', id: member }, item);
  let notice: string | undefined;
  if (model.adapter === 'claude-cli' && shaped.secrets.length > 0) notice = CLAUDE_LOGIN_NOTICE;
  if (model.adapter === 'codex-cli' && !model.ApiKey) {
    if (withSecrets) need({ kind: 'login', id: 'codex' }, item);
    else notice = 'This model uses the Codex login. Copy with secrets to send the login too, or sign in to Codex on that machine.';
  }
  if (model.adapter === 'antigravity-cli' && !model.ApiKey) {
    notice = 'Antigravity sign-ins are never copied (Google\'s terms). Sign in on that machine.';
  }
  return { ...shapedItem(item, model.displayName || model.name, shaped), ...(notice ? { notice } : {}) };
}

async function gatherServer(item: FleetCopyItem, withSecrets: boolean, catalog: Catalog, need: Need): Promise<FleetTransferItem> {
  const config = catalog.servers.find(candidate => candidate.name === item.id);
  if (!config) throw FleetError.of('INVALID_REQUEST', 'This tool server does not exist (any more).', { detail: item.id });
  const shaped = await shapeServer(config, withSecrets);
  const samplingModel = config.sampling?.modelId;
  if (samplingModel) need({ kind: 'model', id: samplingModel }, item);
  return shapedItem(item, config.name, shaped);
}

async function gatherFlow(item: FleetCopyItem, need: Need): Promise<FleetTransferItem> {
  const flow = await flowService.getFlow(item.id);
  if (!flow) throw FleetError.of('INVALID_REQUEST', 'This agent does not exist (any more).', { detail: item.id });
  needPartsOf(flow, item, need);
  return shapedItem(item, flow.name, shapeFlow(flow));
}

function needPartsOf(flow: Flow, item: FleetCopyItem, need: Need): void {
  const references = collectFlowReferences(flow);
  const models = new Set([
    ...(references.modelIds ?? []),
    ...(flow.nodes ?? []).flatMap(node => stepModelIds(node.data?.type ?? node.type, node.data?.properties as Record<string, unknown> | undefined)),
  ]);
  for (const modelId of models) need({ kind: 'model', id: modelId }, item);
  for (const server of references.mcpServerNames ?? []) need({ kind: 'mcp-server', id: server }, item);
  for (const flowId of references.flowIds ?? []) if (flowId !== flow.id) need({ kind: 'flow', id: flowId }, item);
}

/** A Persona's memories go over in batches of this many, so any number of them arrives. */
const MEMORIES_PER_REQUEST = 100;

async function gatherPersona(item: FleetCopyItem, withMemories: boolean, need: Need): Promise<FleetTransferItem[]> {
  if (!await getPersona(item.id)) {
    throw FleetError.of('INVALID_REQUEST', 'This agent with memory does not exist (any more).', { detail: item.id });
  }
  const persona = await readPersonaCopy(item.id);
  const own = new Set(persona.flows.map(flow => flow.id));
  const needOther: Need = (needed, by) => { if (!own.has(needed.id)) need(needed, by); };
  for (const flow of persona.flows) needPartsOf(flow, item, needOther);
  for (const binding of [persona.core, ...persona.behaviors.map(behavior => behavior.binding)]) {
    if (binding?.mode === 'shared') need({ kind: 'flow', id: binding.sharedFlowRef }, item);
  }
  for (const app of persona.apps) need({ kind: 'mcp-server', id: app.name }, item);
  const [first, ...rest] = withMemories ? await readPersonaMemories(item.id, MEMORIES_PER_REQUEST) : [];
  const part = (data: FleetPersonaPart): FleetTransferItem => ({ item, name: persona.name, data, carriesSecrets: false });
  return [
    {
      ...part({ persona, ...(first ? { memory: first } : {}) }),
      leftOut: [...(withMemories ? [] : ['What it remembers']), 'Sign-ins of its apps', 'Open tasks', 'Chats', 'Automations'],
    },
    ...rest.map(memory => part({ memory })),
  ];
}

/** `GET /api/fleet/copyable-settings`: the allow-listed settings that have a value in this workspace. */
export async function copyableSettings(): Promise<FleetCopyableSettings> {
  const values = await Promise.all(COPYABLE_SETTINGS.map(async key => ({ key, value: await loadItem<unknown>(key, null) })));
  return { settings: values.filter(({ value }) => value !== null && value !== undefined).map(({ key }) => key) };
}

async function gatherSetting(item: FleetCopyItem): Promise<FleetTransferItem> {
  const key = COPYABLE_SETTINGS.find(candidate => candidate === item.id);
  if (!key) {
    throw FleetError.of('INVALID_REQUEST', 'This setting cannot be copied.', {
      detail: item.id, action: `Pick one of: ${COPYABLE_SETTINGS.join(', ')}.`,
    });
  }
  const value = await loadItem<unknown>(key, null);
  if (value === null || value === undefined) throw FleetError.of('INVALID_REQUEST', 'This setting has no value here yet.', { detail: key });
  return { item, name: key, data: key === StorageKey.SPEECH_SETTINGS ? settingsToSave(value) : value, carriesSecrets: false };
}

/**
 * Only the login's home copies it out: a machine that holds a copy would make itself a second home, stop taking its
 * home's refreshed logins, and one of the machines would end up signed out. Once the home is unlinked, the copy here
 * is the login's only holder and may become its home.
 */
async function assertCodexLoginHome(): Promise<void> {
  const home = (await readRoamingState())?.home;
  if (!home) return;
  const link = await getLink(home);
  if (!link) return;
  const name = link.localName || link.card.name;
  throw FleetError.of('LOGIN_NOT_COPYABLE', `This machine holds a copy of the Codex login of ${name}, so it cannot pass it on.`, {
    action: `Copy the Codex login from ${name} instead, or sign in to Codex on that machine.`,
  });
}

async function gatherLogin(item: FleetCopyItem, withSecrets: boolean, catalog: Catalog): Promise<FleetTransferItem> {
  if (/^(?:antigravity|agy)(?::|$)/i.test(item.id)) {
    throw FleetError.of('LOGIN_NOT_COPYABLE', 'Antigravity sign-ins are never copied (Google\'s terms).', {
      action: 'Sign in on that machine.',
    });
  }
  if (!withSecrets) {
    throw FleetError.of('INVALID_REQUEST', 'Logins are copied only with secrets.', { action: 'Turn on "with secrets" and copy again.' });
  }
  if (item.id === 'codex') {
    await assertCodexLoginHome();
    const login = await readCodexLogin();
    if (!login) {
      throw FleetError.of('INVALID_REQUEST', 'This machine has no ChatGPT Codex login to copy.', {
        action: 'Sign in to Codex with your ChatGPT account here first.',
      });
    }
    return { item, name: 'Codex (ChatGPT)', data: envelopeOf(login), carriesSecrets: true, secrets: ['Sign-in'] };
  }
  const claude = /^claude:(.+)$/.exec(item.id);
  if (claude) {
    const model = findModel(claude[1], catalog);
    if (model.adapter !== 'claude-cli' || !model.ApiKey) {
      throw FleetError.of('INVALID_REQUEST', 'This model has no Claude login of its own to copy.', {
        action: 'Pick a Claude subscription model that holds a token from "claude setup-token".',
      });
    }
    const shaped = await shapeModel(model, true);
    return { ...shapedItem(item, model.displayName || model.name, shaped), notice: CLAUDE_LOGIN_NOTICE };
  }
  throw FleetError.of('INVALID_REQUEST', 'This login cannot be copied.', { detail: item.id, action: 'Copy "codex" or "claude:<model id>".' });
}

/** The items of each request. Every part of a Persona has one to itself, because what it remembers can be long. */
function requestsOf(items: readonly FleetTransferItem[]): FleetTransferItem[][] {
  const others = items.filter(item => item.item.kind !== 'persona');
  const requests: FleetTransferItem[][] = [];
  for (let from = 0; from < others.length; from += ITEMS_PER_REQUEST) requests.push(others.slice(from, from + ITEMS_PER_REQUEST));
  return [...requests, ...items.filter(item => item.item.kind === 'persona').map(item => [item])];
}

/** One line per item: an item that went over in several parts arrived when all of them did. */
function onePerItem(results: readonly FleetCopyResultItem[]): FleetCopyResultItem[] {
  const lines = new Map<string, FleetCopyResultItem>();
  for (const result of results) {
    const line = lines.get(keyOf(result.item));
    if (!line) lines.set(keyOf(result.item), result);
    else if (line.ok && !result.ok) lines.set(keyOf(result.item), { ...line, ok: false, problem: result.problem });
  }
  return [...lines.values()];
}

/** `POST /api/fleet/machines/[machineId]/copy`. `signal` ends the wait for the person's yes when the caller is gone. */
export async function copyToMachine(machineId: string, request: FleetCopyRequest, signal?: AbortSignal): Promise<FleetCopyResult> {
  const link = await getLink(machineId);
  if (!link || link.revokedAt) throw FleetError.of('NOT_LINKED', 'This machine is not linked.', { action: 'Link it on the Fleet page first.' });
  const name = link.localName || link.card.name;
  const needed = request.withSecrets ? 'logins' : 'manage';
  if (!link.scopesHeld.includes('manage') || (request.withSecrets && !link.scopesHeld.includes('logins'))) {
    throw FleetError.of('SCOPE_DENIED', `${name} does not allow this machine to ${needed === 'logins' ? 'send logins and keys' : 'add things'} there.`, {
      action: `On ${name}, open Fleet and allow "${needed}" for this machine.`,
    });
  }
  const { items, failures } = await gatherCopy(request);
  if (request.agent) await askToSendKeys(request.agent, name, items, signal);
  const delivered: FleetCopyResultItem[] = [];
  for (const part of requestsOf(items)) {
    try {
      const encrypted = part.some(({ item, carriesSecrets }) => carriesSecrets || item.kind === 'persona');
      const answer = await fleetJson<FleetCopyResult>(machineId, receivePath(encrypted), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ withSecrets: request.withSecrets, ...(request.agent ? { byAgent: true } : {}), items: part }),
        timeoutMs: RECEIVE_TIMEOUT_MS,
      });
      if (Array.isArray(answer?.results)) delivered.push(...answer.results);
    } catch (error) {
      const problem = problemFrom(error);
      delivered.push(...part.map(item => failed(item.item, problem, item.neededBy)));
    }
  }
  if (items.length > 0) noteDescriptionChanged(machineId);
  const codex = items.find(item => item.item.kind === 'login' && item.item.id === 'codex');
  if (codex && delivered.some(result => result.ok && result.item.kind === 'login' && result.item.id === 'codex')) {
    const login = await readCodexLogin();
    if (login) await noteLoginCopied(machineId, login);
  }
  const results = onePerItem([...delivered, ...failures]);
  const failedCount = results.filter(result => !result.ok).length;
  recordFleetEvent({
    kind: 'copy', toMachineId: machineId,
    text: failedCount
      ? `Copied ${results.length - failedCount} of ${results.length} items to ${name}.`
      : `Copied ${results.length} ${results.length === 1 ? 'item' : 'items'} to ${name}.`,
  });
  return {
    results,
    ...(failedCount ? {
      problem: fleetProblem('COPY_PARTIAL', `${failedCount} of ${results.length} items could not be copied.`, {
        action: 'Each item below says why and what to do.',
      }),
    } : {}),
  };
}
