import { createHmac } from 'node:crypto';
import { FLEET_KEPT_KINDS, type FleetCopyItem, type FleetCopyItemKind, type FleetItemFingerprint, type FleetKeptKind } from '@/shared/types/fleet';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';
import type { StorageKey } from '@/shared/types/storage';
import { runsElsewhere } from '@/shared/a2aModels';
import { sameKeyDestination } from '@/shared/types/model/keyDestination';
import { isRecord, propertyOf } from '@/shared/utils/records';
import { identityDigest } from '@/backend/utils/identityDigest';
import { isGlobalReference } from '@/backend/services/sharedItems/secrets';
import { flowService } from '@/backend/services/flow';
import { isShippedAgentUnedited } from '@/backend/services/flow/defaultAgent';
import { mcpService } from '@/backend/services/mcp';
import { shippedDescriptorForConfig } from '@/backend/services/mcp/shippedServers';
import { modelService } from '@/backend/services/model';
import { agentWithAppNames, appsNamedInAgent } from '@/utils/shared/appNamesInAgent';
import { loadItem } from '@/utils/storage/backend';
import { COPYABLE_SETTINGS } from './copyRules';
import { shapeFlow, shapeModel, shapeServer, shapeSetting, type WithSecrets } from './copyShape';
import { FleetError } from './errors';
import { canonical } from './machineChanges';
import { serverRelayOf } from './relayHolders';

/** The things of this FLUJO that can be kept in step with another machine (#1892), and how two states are told apart. */

export type KeptItem = { item: FleetCopyItem & { kind: FleetKeptKind }; name: string } & (
  | { kind: 'model'; data: Model }
  | { kind: 'mcp-server'; data: MCPServerConfig }
  | { kind: 'flow'; data: Flow }
  | { kind: 'setting'; data: unknown }
);

/** An item as it is stored here or as it travels. */
export interface ItemContent {
  kind: FleetKeptKind;
  data: unknown;
}

export const isKeptKind = (kind: FleetCopyItemKind): kind is FleetKeptKind => (FLEET_KEPT_KINDS as readonly string[]).includes(kind);

const modelItem = (data: Model): KeptItem => ({ kind: 'model', item: { kind: 'model', id: data.id }, name: data.displayName || data.name, data });
const serverItem = (data: MCPServerConfig): KeptItem => ({ kind: 'mcp-server', item: { kind: 'mcp-server', id: data.name }, name: data.name, data });
const flowItem = (data: Flow): KeptItem => ({ kind: 'flow', item: { kind: 'flow', id: data.id }, name: data.name, data });

async function settingItem(key: StorageKey): Promise<KeptItem | null> {
  const data = await loadItem<unknown>(key, null);
  return data === null || data === undefined ? null : { kind: 'setting', item: { kind: 'setting', id: key }, name: key, data: shapeSetting(key, data) };
}

async function servers(): Promise<MCPServerConfig[]> {
  const configs = await mcpService.loadServerConfigs();
  if (!Array.isArray(configs)) throw FleetError.of('INTERNAL', 'The apps could not be read right now.', { detail: configs.error, action: 'Try again in a moment.' });
  return configs;
}

/**
 * Whether every machine has its own of this: an app that comes with FLUJO, an agent that belongs to an agent with
 * memory, an outside agent connected here, and what "Use here" made to reach a third machine.
 */
export function belongsToItsMachine({ kind, data }: ItemContent): boolean {
  switch (kind) {
    case 'model': return runsElsewhere(data as Model);
    case 'mcp-server': {
      const config = data as MCPServerConfig;
      return (config.transport === 'stdio' && shippedDescriptorForConfig(config) !== undefined)
        || ('serverUrl' in config && serverRelayOf(config.serverUrl) !== null);
    }
    case 'flow': return Boolean((data as Flow).personaOwnership) || isShippedAgentUnedited(data as Flow);
    case 'setting': return false;
  }
}

export async function listItems(kind: FleetKeptKind): Promise<KeptItem[]> {
  const read = async (): Promise<Array<KeptItem | null>> => {
    switch (kind) {
      case 'model': return (await modelService.loadModels()).map(modelItem);
      case 'mcp-server': return (await servers()).map(serverItem);
      case 'flow': return (await flowService.loadFlows()).map(flowItem);
      case 'setting': return Promise.all(COPYABLE_SETTINGS.map(settingItem));
    }
  };
  return (await read()).filter((item): item is KeptItem => item !== null && !belongsToItsMachine(item));
}

/** The item as this FLUJO holds it now, or null. */
export async function readItem(item: FleetCopyItem): Promise<KeptItem | null> {
  switch (item.kind) {
    case 'model': {
      const model = (await modelService.loadModels()).find(candidate => candidate.id === item.id);
      return model ? modelItem(model) : null;
    }
    case 'mcp-server': {
      const config = (await servers()).find(candidate => candidate.name === item.id);
      return config ? serverItem(config) : null;
    }
    case 'flow': {
      const flow = await flowService.getFlow(item.id);
      return flow ? flowItem(flow) : null;
    }
    case 'setting': {
      const key = COPYABLE_SETTINGS.find(candidate => candidate === item.id);
      return key ? settingItem(key) : null;
    }
    default: return null;
  }
}

/** The parts of an item both machines share. Whether an app is switched on is each machine's own choice. */
export async function sharedPart({ kind, data }: ItemContent, withKeys: WithSecrets): Promise<unknown> {
  switch (kind) {
    case 'model': return (await shapeModel(data as Model, withKeys)).data;
    case 'mcp-server': {
      const { disabled: _disabled, ...shared } = (await shapeServer(data as MCPServerConfig, withKeys)).data;
      return shared;
    }
    case 'flow': return shapeFlow(data as Flow).data;
    case 'setting': return data;
  }
}

/** Tells two states of an item apart without holding it: `salt` never leaves this FLUJO, so nobody can test keys against it. */
export async function fingerprintOf(item: ItemContent, withKeys: boolean, salt: string): Promise<FleetItemFingerprint> {
  const content = identityDigest(canonical(await sharedPart(item, false)));
  if (!withKeys) return { content };
  return { content, keys: createHmac('sha256', salt).update(canonical(await sharedPart(item, true))).digest('hex') };
}

/** Whether the item is as it was. Keys count only when both states were read with them. */
export function unchangedSince(now: FleetItemFingerprint, then: FleetItemFingerprint): boolean {
  return now.content === then.content && (!now.keys || !then.keys || now.keys === then.keys);
}

/** An app without the headers whose secret value was typed in here: a copy without keys brings no such header. */
export async function withoutTypedHeaders(app: MCPServerConfig): Promise<MCPServerConfig> {
  const closed = propertyOf(await sharedPart({ kind: 'mcp-server', data: app }, false), 'headers');
  if (!('headers' in app) || !isRecord(closed)) return app;
  return { ...app, headers: Object.fromEntries(Object.entries(app.headers ?? {}).filter(([name]) => propertyOf(closed[name], 'value') !== '')) };
}

/** An agent with the names its apps had before, unless `arriving` still names them so: only their new names tell it from how it was. */
export async function withFormerAppNames(agent: Flow, arriving: Flow): Promise<Flow> {
  const named = new Set(appsNamedInAgent(arriving));
  const before = (await servers()).flatMap(({ name, formerNames }) => formerNames?.length ? [[name, formerNames.at(-1)!.name] as const] : []);
  return agentWithAppNames(agent, new Map(before.filter(([, former]) => !named.has(former))));
}

function losesSecret(open: unknown, closed: unknown, arriving: unknown): boolean {
  if (isRecord(open)) {
    return Object.entries(open).some(([key, value]) => losesSecret(value, propertyOf(closed, key), propertyOf(arriving, key)));
  }
  return open !== closed && open !== arriving;
}

/** Whether `current` holds a key or password that `arriving` would replace or empty. One that is empty here is only filled in. */
export async function losesKeys(current: ItemContent, arriving: ItemContent): Promise<boolean> {
  const [open, closed, next] = await Promise.all([sharedPart(current, true), sharedPart(current, false), sharedPart(arriving, true)]);
  return losesSecret(open, closed, next);
}

/** Keys and passwords of an app that go to its address, not to the program it starts. */
const goesToAddress = (field: string) => field !== 'env' && field !== 'launch';

/**
 * What arrived without its keys and passwords, with those of `here` in the places that were left empty, and whether
 * one of them has no place there: it was taken out, something else stands in it, or it would go to another address.
 * A field that did not arrive at all stays as it is here.
 */
export async function withKeysOf(here: ItemContent, arriving: unknown): Promise<{ data: unknown; losesKeys: boolean }> {
  const [stored, closed] = await Promise.all([sharedPart(here, 'as-stored'), sharedPart(here, false)]);
  const sameAddress = here.kind === 'model'
    ? sameKeyDestination(here.data as Model, arriving as Model)
    : ['transport', 'serverUrl'].every(field => propertyOf(closed, field) === propertyOf(arriving, field));
  let loses = false;
  const keep = (own: unknown, without: unknown, next: unknown, mayStay: boolean): unknown => {
    if (isRecord(own)) {
      const kept = isRecord(next) ? structuredClone(next) : undefined;
      for (const [field, value] of Object.entries(own)) {
        const at = propertyOf(next, field);
        const result = keep(value, propertyOf(without, field), at, mayStay);
        if (kept && result !== at) kept[field] = result;
      }
      return kept ?? next;
    }
    if (typeof own !== 'string') return next;
    if (isGlobalReference(own)) return next === '' && mayStay ? own : next;
    if (own === without) return next;
    if (mayStay && (next === without || next === '')) return own;
    loses = true;
    return next;
  };
  const data = { ...arriving as Record<string, unknown> };
  for (const [field, value] of Object.entries(stored as Record<string, unknown>)) {
    const mayStay = sameAddress || (here.kind === 'mcp-server' && !goesToAddress(field));
    if (mayStay && !(field in data)) continue;
    const result = keep(value, propertyOf(closed, field), data[field], mayStay);
    if (result !== data[field]) data[field] = result;
  }
  return { data, losesKeys: loses };
}
