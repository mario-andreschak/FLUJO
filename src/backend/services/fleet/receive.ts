import type {
  FleetCopyNote, FleetCopyResult, FleetCopyResultItem, FleetProblem, FleetReceiveRequest, FleetTransferItem,
} from '@/shared/types/fleet';
import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { DEFAULT_WORKSPACE, runWithWorkspace } from '@/utils/workspace';
import { flowService } from '@/backend/services/flow';
import {
  copiedPersonaId, PersonaCopySchema, PersonaMemoryCopySchema, storePersonaCopy, storePersonaMemories,
} from '@/backend/services/enduringAgents/personaCopy';
import { listPersonas } from '@/backend/services/enduringAgents/store';
import { modelService } from '@/backend/services/model';
import { keyNeededAt } from '@/backend/services/model/storedKey';
import { mcpService } from '@/backend/services/mcp';
import { noteDescriptionChanged } from './describeFreshness';
import { onePerCopyItem } from './copyResults';
import { FleetError, fleetProblem, problemFrom } from './errors';
import { recordFleetEvent } from './events';
import { asWorkOf } from './fleetCaller';
import { withKeysOf, type ItemContent } from './inStepItems';
import type { FleetPrincipal } from './internalAuth';
import { getLink } from './links';
import { CLAUDE_LOGIN, COPYABLE_SETTINGS, RETIRED_SETTINGS } from './copyRules';
import { noteItemSave, settingContent } from './machineChanges';
import { missingPrograms } from './programCheck';
import { receiveCopiedLogin } from './loginRoaming';

/**
 * `POST /api/fleet/receive` (#1887): a linked machine sends models, tool servers, agents, settings and logins.
 *
 * Everything is stored through this FLUJO's own stores in its default workspace, so keys are encrypted with this
 * machine's key. The sender needs `manage`; items that carry secrets or are logins also need `logins`. Every item
 * gets its own result: one that fails never stops the others, and a tool server whose program is missing here is
 * stored switched off and reported.
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function validate(body: unknown): FleetReceiveRequest {
  if (!isRecord(body) || !Array.isArray(body.items)) {
    throw FleetError.of('INVALID_REQUEST', 'The items to copy did not arrive complete.');
  }
  for (const item of body.items as unknown[]) {
    if (!isRecord(item) || !isRecord(item.item) || typeof item.item.kind !== 'string' || typeof item.item.id !== 'string'
        || typeof item.name !== 'string' || typeof item.carriesSecrets !== 'boolean') {
      throw FleetError.of('INVALID_REQUEST', 'The items to copy did not arrive complete.');
    }
  }
  const progress = body.progress;
  if (progress !== undefined && (!isRecord(progress) || typeof progress.continues !== 'boolean' || !Array.isArray(progress.results)
      || progress.results.some(result => !isRecord(result) || !isRecord(result.item)
        || typeof result.item.kind !== 'string' || typeof result.item.id !== 'string' || typeof result.ok !== 'boolean'))) {
    throw FleetError.of('INVALID_REQUEST', 'The results of the earlier copy parts did not arrive complete.');
  }
  return {
    withSecrets: body.withSecrets === true,
    byAgent: body.byAgent === true,
    items: body.items as FleetTransferItem[],
    ...(progress ? { progress: progress as FleetReceiveRequest['progress'] } : {}),
  };
}

interface Outcome {
  name?: string;
  notice?: string;
  note?: FleetCopyNote;
  problem?: FleetProblem;
}

export interface Delivery {
  principal: FleetPrincipal;
  request: FleetReceiveRequest;
  /** What the sending machine is called here. */
  from: string;
}

/** Things a linked machine sent, once it may add things here. */
export async function openDelivery(principal: FleetPrincipal | null, body: unknown): Promise<Delivery> {
  if (!principal) throw FleetError.of('SCOPE_DENIED', 'Only a connected machine can copy things here.');
  if (!principal.scopes.includes('manage')) {
    throw FleetError.of('SCOPE_DENIED', 'That machine may not add things here.', {
      action: 'Allow "Change settings" for it on the page Machines here.',
    });
  }
  const request = validate(body);
  const from = (await getLink(principal.peerId).catch(() => null))?.card.name ?? 'another machine';
  return { principal, request, from };
}

export async function receiveItems(sender: FleetPrincipal | null, body: unknown): Promise<FleetCopyResult> {
  const delivery = await openDelivery(sender, body);
  const { principal, request, from } = delivery;
  const receiveAll = async () => {
    const out: FleetCopyResultItem[] = [];
    for (const transfer of request.items) out.push(await receiveOne(delivery, transfer));
    return out;
  };
  const results = await runWithWorkspace(DEFAULT_WORKSPACE, () => request.byAgent ? asWorkOf(principal.peerId, receiveAll) : receiveAll());
  const copied = onePerCopyItem([...(request.progress?.results ?? []), ...results]);
  const stored = copied.filter(result => result.ok).length;
  if (results.length > 0) noteDescriptionChanged();
  if (!request.progress?.continues && copied.length > 0) recordFleetEvent({
    kind: 'copy', machineId: principal.peerId,
    copy: { direction: 'from', items: copied.map(({ item, name, ok }) => ({ item, name, ok })) },
    text: `Received ${stored} of ${copied.length} items from ${from}.`,
  });
  return { results, ...(request.byAgent ? { listedThere: true as const } : {}) };
}

export async function receiveOne({ principal, request, from }: Delivery, transfer: FleetTransferItem): Promise<FleetCopyResultItem> {
  const base = {
    item: { kind: transfer.item.kind, id: transfer.item.id },
    name: transfer.name,
    ...(transfer.neededBy ? { neededBy: transfer.neededBy } : {}),
    ...(transfer.leftOut?.length ? { leftOut: transfer.leftOut } : {}),
  };
  try {
    if ((transfer.carriesSecrets || transfer.item.kind === 'login') && !principal.scopes.includes('logins')) {
      throw FleetError.of('SCOPE_DENIED', 'That machine may not send logins or keys here.', {
        action: 'Allow "Copy logins" for it on the page Machines here, or copy without secrets.',
      });
    }
    if (transfer.carriesSecrets && !request.withSecrets) {
      throw FleetError.of('INVALID_REQUEST', 'A key arrived although the copy was made without secrets.');
    }
    const outcome = await store(principal, transfer, from);
    const { notice, note } = outcome.notice ? outcome : transfer;
    return {
      ...base,
      ...(outcome.name ? { name: outcome.name } : {}),
      ok: !outcome.problem,
      ...(outcome.problem ? { problem: outcome.problem } : {}),
      ...(notice ? { notice } : {}),
      ...(note ? { note } : {}),
    };
  } catch (error) {
    return { ...base, ok: false, problem: problemFrom(error) };
  }
}

async function store(principal: FleetPrincipal, transfer: FleetTransferItem, from: string): Promise<Outcome> {
  switch (transfer.item.kind) {
    case 'model': return storeModel(transfer, from);
    case 'mcp-server': return storeServer(transfer);
    case 'flow': return storeFlow(transfer, from);
    case 'setting': return storeSetting(transfer);
    case 'login': return storeLogin(principal, transfer, from);
    case 'persona': return storePersona(transfer, from);
    default:
      throw FleetError.of('INVALID_REQUEST', 'This kind of item cannot be copied here.', { detail: String(transfer.item.kind) });
  }
}

function fromSuffix(name: string, from: string): string {
  return `${name} (from ${from})`;
}

function isModelData(value: unknown): value is Model {
  return isRecord(value) && typeof value.id === 'string' && typeof value.name === 'string'
    && (value.ApiKey === undefined || typeof value.ApiKey === 'string');
}

function isFlowData(value: unknown): value is Flow {
  return isRecord(value) && typeof value.id === 'string' && typeof value.name === 'string'
    && Array.isArray(value.nodes) && Array.isArray(value.edges);
}

/** What arrived without keys, with those that are here: a key that was typed in here goes only when the person says so. */
async function keepingKeys<T>(here: ItemContent, arriving: T, { name, replace }: FleetTransferItem): Promise<T> {
  const { data, losesKeys } = await withKeysOf(here, arriving);
  if (losesKeys && !replace) {
    throw FleetError.of('KEY_STAYS', `"${name}" is different there, and replacing it would remove a key or password that was typed in there.`, {
      action: 'It stays as it is there. To replace it, copy it on the page Machines and choose "Replace there", or copy it with keys and passwords.',
    });
  }
  return data as T;
}

async function storeModel(transfer: FleetTransferItem, from: string): Promise<Outcome> {
  if (!isModelData(transfer.data)) {
    throw FleetError.of('INVALID_REQUEST', 'The model did not arrive complete.');
  }
  const sent: Model = { ...transfer.data, ApiKey: transfer.data.ApiKey ?? '' };
  const models = await modelService.loadModels();
  const existing = models.find(candidate => candidate.id === sent.id);
  const model = existing && !transfer.carriesSecrets ? await keepingKeys({ kind: 'model', data: existing }, sent, transfer) : sent;
  if (existing && !transfer.carriesSecrets) model.ApiKey ||= existing.ApiKey;
  const display = model.displayName?.trim();
  if (display && models.some(candidate => candidate.id !== model.id && candidate.displayName?.trim().toLowerCase() === display.toLowerCase())) {
    model.displayName = fromSuffix(display, from);
  }
  const result = await (existing ? modelService.updateModel(model, { withDeletedMembers: true }) : modelService.addModel(model, { withDeletedMembers: true }));
  if (!result.success) {
    throw FleetError.of('INVALID_REQUEST', 'This model could not be saved there.', { detail: result.error, action: 'Fix the model here, then copy it again.' });
  }
  return {
    name: model.displayName || model.name,
    ...(result.keyNeeded && { notice: keyNeededAt(result.keyNeeded).error, note: { code: 'key-needed', values: { place: result.keyNeeded } } }),
  };
}

async function storeServer(transfer: FleetTransferItem): Promise<Outcome> {
  if (!isRecord(transfer.data) || typeof transfer.data.name !== 'string' || typeof transfer.data.transport !== 'string') {
    throw FleetError.of('INVALID_REQUEST', 'The app did not arrive complete.');
  }
  let config = { ...(transfer.data as MCPServerConfig) } as MCPServerConfig & Record<string, unknown>;
  const configs = await mcpService.loadServerConfigs();
  if (!Array.isArray(configs)) {
    throw FleetError.of('INTERNAL', 'This machine could not read its apps.', { detail: configs.error, action: 'Try again in a moment.' });
  }
  const existing = configs.find(candidate => candidate.name === (transfer.formerly ?? config.name));
  const missing = await missingPrograms(config);
  if (missing.length > 0 && existing) {
    return {
      problem: fleetProblem('APP_PROGRAM_MISSING', `The app "${config.name}" stayed as it was there. Missing on that machine: ${missing.join(', ')}.`, {
        action: `Install ${missing.join(' and ')} there, then copy the app again.`,
      }),
    };
  }
  if (existing && !transfer.carriesSecrets) config = await keepingKeys({ kind: 'mcp-server', data: existing }, config, transfer);
  if (existing && 'serverUrl' in existing && existing.serverUrl !== config.serverUrl) {
    if (existing.headers) config.headers ??= {};
    if ('oauthClientSecret' in existing) config.oauthClientSecret ??= '';
  }
  if (missing.length > 0) config.disabled = true;
  const result = await mcpService.updateServerConfig(existing?.name ?? config.name, config, { add: true });
  if ('error' in result) {
    throw FleetError.of('INVALID_REQUEST', 'This app could not be saved there.', { detail: String(result.error) });
  }
  if (missing.length > 0) {
    return {
      problem: fleetProblem('APP_PROGRAM_MISSING', `The app "${config.name}" is there now, but switched off. Missing on that machine: ${missing.join(', ')}.`, {
        action: `Install ${missing.join(' and ')} there, then switch the app on there.`,
      }),
    };
  }
  return {};
}

async function storeFlow(transfer: FleetTransferItem, from: string): Promise<Outcome> {
  if (!isFlowData(transfer.data)) {
    throw FleetError.of('INVALID_REQUEST', 'The agent did not arrive complete.');
  }
  const flow: Flow = { ...transfer.data };
  const flows = await flowService.loadFlows();
  if (flows.some(candidate => candidate.id !== flow.id && candidate.name.trim().toLowerCase() === flow.name.trim().toLowerCase())) {
    flow.name = fromSuffix(flow.name, from);
  }
  const owner = flows.find(candidate => candidate.id === flow.id)?.personaOwnership;
  const result = await flowService.saveFlow({ ...flow, ...(owner ? { personaOwnership: owner } : {}) });
  if (!result.success) {
    throw FleetError.of('INVALID_REQUEST', 'This agent could not be saved there.', { detail: result.error });
  }
  return { name: flow.name };
}

async function storePersona(transfer: FleetTransferItem, from: string): Promise<Outcome> {
  if (!isRecord(transfer.data)) throw FleetError.of('INVALID_REQUEST', 'The agent with memory did not arrive complete.');
  const { persona, memory } = transfer.data;
  try {
    if (persona === undefined) {
      await storePersonaMemories(transfer.item.id, memory);
      return {};
    }
    const copy = PersonaCopySchema.parse(persona);
    const id = await copiedPersonaId(transfer.item.id);
    if ((await listPersonas()).some(other => other.id !== id && other.name.trim().toLowerCase() === copy.name.trim().toLowerCase())) {
      copy.name = fromSuffix(copy.name.slice(0, 120), from.slice(0, 30));
    }
    const stored = await storePersonaCopy(transfer.item.id, copy, memory === undefined ? undefined : PersonaMemoryCopySchema.parse(memory));
    return { name: stored.name };
  } catch (error) {
    throw FleetError.of('INVALID_REQUEST', 'This agent with memory could not be saved here.', {
      detail: error instanceof Error ? error.message : String(error),
      action: 'Check that everything it needs was copied, then copy it again.',
    });
  }
}

async function storeSetting(transfer: FleetTransferItem): Promise<Outcome> {
  if (RETIRED_SETTINGS.includes(transfer.item.id)) return {};
  const key = COPYABLE_SETTINGS.find(candidate => candidate === transfer.item.id);
  if (!key) throw FleetError.of('INVALID_REQUEST', 'This setting cannot be copied here.', { detail: transfer.item.id });
  const before = await loadItem<unknown>(key, null);
  await saveItem(key, transfer.data);
  await noteItemSave('setting', { itemId: key, name: key, before: settingContent(before), after: settingContent(await loadItem<unknown>(key, null)) });
  return {};
}

async function storeLogin(principal: FleetPrincipal, transfer: FleetTransferItem, from: string): Promise<Outcome> {
  const id = transfer.item.id;
  if (/^(?:antigravity|agy)(?::|$)/i.test(id)) {
    throw FleetError.of('LOGIN_NOT_COPYABLE', 'Antigravity sign-ins are never copied (Google\'s terms).', { action: 'Sign in on this machine.' });
  }
  if (id === 'codex') return receiveCopiedLogin(principal.peerId, transfer.data);
  if (id.startsWith('claude:')) {
    const outcome = await storeModel(transfer, from);
    return { ...outcome, ...CLAUDE_LOGIN };
  }
  throw FleetError.of('INVALID_REQUEST', 'This login cannot be copied here.', { detail: id });
}
