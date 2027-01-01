import { paymentOf } from '@/shared/types/model/connection';
import { modelApiName } from '@/shared/types/model/apiName';
import { flowApiName } from '@/shared/types/flow/apiName';
import type { FleetDirectoryEntry, FleetLinkRecord, FleetOffers, FleetScope, FleetUsedHere } from '@/shared/types/fleet';
import type { Model } from '@/shared/types/model';
import { runsElsewhere } from '@/shared/a2aModels';
import { DEFAULT_FLUJO_AGENT_ID } from '@/shared/flujoAgent';
import { flowService } from '@/backend/services/flow';
import { modelService } from '@/backend/services/model';
import { mcpService } from '@/backend/services/mcp';
import { isDirectModelCallsEnabled } from '@/backend/services/workspace/modelAccess';
import { fleetJson } from './client';
import { FleetError, problemFrom } from './errors';
import { wholeComputerApp } from '@/backend/services/mcp/appUse';
import { isBuiltInFlujoServer } from './fleetCaller';
import { listLinks } from './links';
import { describeManaged } from './machines';
import { rememberPaymentsOf } from './paymentsThere';
import { noteWhatReachesAll } from './relayTokens';
import { usedHere } from './usedHere';

/**
 * What a machine offers to its linked machines (#1884, #1890): its models and agents under the names its
 * OpenAI-compatible surface answers to (`/v1/models`), and its tool servers. Names only, never a key.
 */

const OFFERS_TIMEOUT_MS = 10_000;

/**
 * The name a model is offered under, and the id this machine's OpenAI-style API answers to for it; null when it has no name or
 * runs somewhere else (offering it on would let two machines ask each other in a circle).
 */
export function offeredModel(model: Model): { name: string; callAs: string } | null {
  if (runsElsewhere(model)) return null;
  const name = (model.fallbackPolicy ? model.name : model.displayName?.trim() || model.name || '').trim();
  if (!name) return null;
  return { name, callAs: model.fallbackPolicy ? name : `model-${modelApiName(model)}` };
}

/** This machine's model a linked machine asks for by its `callAs` id, among the models outside apps may use. */
export async function findOfferedModel(callAs: string): Promise<Model | null> {
  const models = await modelService.loadModelsFor('outside-app');
  return models.find(model => offeredModel(model)?.callAs === callAs) ?? null;
}

/**
 * `forScopes`: the scopes of the linked machine that asks. FLUJO's own tool server is left out unless its link
 * allows `impersonate` (`/mcp-proxy` refuses it otherwise, see `isServerExposed`).
 */
export async function localOffers(forScopes?: readonly FleetScope[]): Promise<FleetOffers> {
  const [models, flows, servers] = await Promise.all([
    isDirectModelCallsEnabled().then(enabled => enabled ? modelService.loadModelsFor('outside-app') : []),
    flowService.loadFlows(),
    mcpService.loadServerConfigs(),
  ]);
  const offeredModels: FleetOffers['models'] = [];
  for (const model of models) {
    const offered = offeredModel(model);
    if (!offered) continue;
    const { name, callAs } = offered;
    offeredModels.push({ id: model.id, name, callAs, ...(model.provider ? { provider: model.provider } : {}), payment: paymentOf(model, models) });
  }
  return {
    models: offeredModels,
    agents: (Array.isArray(flows) ? flows : []).map(flow => ({
      id: flow.id, name: flow.name, callAs: `flow-${flowApiName(flow)}`, ...(flow.id === DEFAULT_FLUJO_AGENT_ID ? { isDefault: true } : {}),
    })),
    tools: await Promise.all((Array.isArray(servers) ? servers : [])
      .filter(server => !forScopes || forScopes.includes('impersonate') || !isBuiltInFlujoServer(server))
      .map(async server => ({ name: server.name, enabled: !server.disabled, wholeComputer: await wholeComputerApp(server) !== undefined }))),
  };
}

/**
 * Another machine's offers, through the fleet link (scope `read`). A `background` read (the directory) neither wakes
 * the machine nor counts as use, so listing the fleet never keeps a sleep-when-idle machine awake.
 */
export async function machineOffers(machineId: string, options: { background?: boolean } = {}): Promise<FleetOffers> {
  const offers = await fleetJson<FleetOffers>(machineId, '/api/fleet/offers', {
    timeoutMs: OFFERS_TIMEOUT_MS, ...(options.background ? { background: true } : {}),
  });
  if (!offers || !Array.isArray(offers.models) || !Array.isArray(offers.agents) || !Array.isArray(offers.tools)) {
    throw FleetError.of('PEER_REFUSED', 'The other machine did not say what it offers.', {
      action: 'Update FLUJO on that machine to the same version as this one.',
    });
  }
  await noteWhatReachesAll(machineId, offers.tools);
  return { ...offers, machineId };
}

async function entryFor(link: FleetLinkRecord, used: FleetUsedHere[] = []): Promise<FleetDirectoryEntry> {
  const base = {
    machineId: link.machineId,
    name: link.localName || link.card.name,
    kind: link.card.kind,
    isThis: false,
    scopesHeld: link.scopesHeld,
    usedHere: used,
    ...(link.lastSeenAt ? { lastSeenAt: link.lastSeenAt } : {}),
  };
  const managed = await describeManaged(link).catch(() => ({ state: undefined }));
  if (managed.state === 'sleeping' || managed.state === 'deleting' || managed.state === 'creating') {
    return { ...base, state: managed.state };
  }
  if (!link.scopesHeld.includes('read')) return { ...base, state: managed.state ?? 'unknown' };
  try {
    const offers = await machineOffers(link.machineId, { background: true });
    void rememberPaymentsOf(link.machineId, offers);
    return { ...base, state: managed.state ?? 'online', offers };
  } catch (error) {
    const problem = problemFrom(error);
    const state = problem.code === 'PEER_UNREACHABLE' || problem.code === 'PEER_TIMEOUT' ? 'offline' : managed.state ?? 'unknown';
    return { ...base, state, problem };
  }
}

/** Every linked machine, or only the one asked for, with its state and offers, for fleet tools and the "use here" picker. Sleeping machines are not woken. */
export async function fleetDirectory(only?: string | null): Promise<FleetDirectoryEntry[]> {
  const [links, used] = await Promise.all([listLinks(), usedHere()]);
  return Promise.all(links.filter(link => !link.revokedAt && (!only || link.machineId === only)).map(link => entryFor(link, used.get(link.machineId))));
}
