import { createHash } from 'node:crypto';
import type { FleetLinkRecord, FleetOffers, FleetUseKind, FleetUseRequest, FleetUseResult } from '@/shared/types/fleet';
import type { Model } from '@/shared/types/model';
import { fleetModelName, hasAutomaticFleetName, isAutomaticFleetDescription, FLEET_MODEL_PROVIDER } from '@/shared/fleetModels';
import type { MCPStreamableConfig } from '@/shared/types/mcp';
import { modelService } from '@/backend/services/model';
import { mcpService } from '@/backend/services/mcp';
import { getCurrentWorkspace } from '@/utils/workspace';
import { fleetFetch } from './client';
import { FleetError } from './errors';
import { recordFleetEvent } from './events';
import { freeServerKey, hasAutomaticServerName, shownServerNames } from './fleetServerNames';
import { getLink, linkName, listLinks } from './links';
import { localOrigin } from './localOrigin';
import { machineOffers } from './offers';
import { pointsAtRelay } from './relayHolders';
import { withNewRelayToken } from './relayTokens';

/**
 * "Use here" (#1884): another machine's model, agent or tool server becomes usable on this FLUJO.
 *
 * Models and agents become a Fleet model (#1954, provider `fleet`): it runs on the other machine as that machine's
 * agent, with that machine's tools and the tools the chat here offers, and the chat here shows its answer and tool
 * steps (see the Fleet adapter). Its address is this FLUJO's own relay (`/api/fleet/machines/[machineId]/v1`), which
 * passes each request through the signed fleet link to the other machine's `/v1/responses`. It is named
 * "<model> · <machine>", with the name this FLUJO gives the machine, and follows renames of the machine (see
 * fleetModelNames.ts).
 *
 * Tool servers become a streamable-HTTP tool server pointing at `/api/fleet/machines/[machineId]/mcp/[server]`,
 * which passes MCP requests on to the other machine's `/mcp-proxy/[server]` (scope `tools`).
 */

const KIND_WORDS: Record<FleetUseKind, string> = { model: 'model', agent: 'agent', 'tool-server': 'tool server' };

export function validateUseRequest(value: unknown): FleetUseRequest {
  const body = value as Partial<FleetUseRequest> | null;
  if (!body || !['model', 'agent', 'tool-server'].includes(body.kind as string) || typeof body.id !== 'string' || !body.id.trim() || body.id.length > 256) {
    throw FleetError.of('INVALID_REQUEST', 'Say what to use: kind ("model", "agent" or "tool-server") and its id or name.');
  }
  return { kind: body.kind as FleetUseKind, id: body.id.trim() };
}

function same(a: string, b: string): boolean {
  return a === b || a.toLowerCase() === b.toLowerCase();
}

/** Finds an offered model or agent by its id, name or `callAs` name. */
export function findOffered(offers: FleetOffers, kind: 'model' | 'agent', wanted: string) {
  const list = kind === 'model' ? offers.models : offers.agents;
  return list.find(entry => entry.id === wanted || entry.callAs === wanted)
    ?? list.find(entry => same(entry.name, wanted) || same(entry.callAs, wanted));
}

export function relayBase(machineId: string): string {
  return `${localOrigin()}/api/fleet/machines/${machineId}/v1`;
}

export function relayMcpUrl(machineId: string, server: string): string {
  return `${localOrigin()}/api/fleet/machines/${machineId}/mcp/${encodeURIComponent(server)}`;
}

function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 12);
}

/** Two linked machines may share a name; the model of the second one then also names its machine id. */
function distinctName(name: string, machineId: string, id: string, models: readonly Model[]): string {
  const taken = (candidate: string) => models.some(model => model.id !== id && model.displayName?.trim().toLowerCase() === candidate.toLowerCase());
  return taken(name) ? `${name} (${machineId.slice(2, 8)})` : name;
}

const SERVER_NAME_TAKEN = new Error('Another app took this name while this one was being saved.');

async function saveServerHere(link: FleetLinkRecord, server: string): Promise<{ key: string; updated: boolean }> {
  const { machineId } = link;
  for (;;) {
    const loaded = await mcpService.loadServerConfigs();
    const configs = Array.isArray(loaded) ? loaded : [];
    const pointing = configs.find(config => 'serverUrl' in config && pointsAtRelay(config.serverUrl, machineId, { kind: 'tool-server', server }));
    const key = pointing?.name ?? freeServerKey(server, link, configs);
    try {
      await withNewRelayToken(machineId, { workspace: getCurrentWorkspace(), kind: 'tool-server', id: server }, async token => {
        const config: Partial<MCPStreamableConfig> = {
          name: key,
          transport: 'streamable',
          serverUrl: relayMcpUrl(machineId, server),
          headers: { Authorization: { value: `Bearer ${token}`, metadata: { isSecret: true } } },
          disabled: false,
          ...(!pointing || hasAutomaticServerName(pointing, link) ? { fleet: { savedAs: key } } : {}),
        };
        const saved = await mcpService.updateServerConfig(key, config, { createOnly: !pointing });
        if (!('error' in saved)) return;
        if (!pointing && saved.statusCode === 409) throw SERVER_NAME_TAKEN;
        throw FleetError.of('INTERNAL', 'The tool server could not be added here.', { detail: String(saved.error) });
      });
      return { key, updated: Boolean(pointing) };
    } catch (error) {
      if (error !== SERVER_NAME_TAKEN) throw error;
    }
  }
}

/** The name the app list shows for a saved app; its saved key when the list cannot be read. */
async function shownNameOf(key: string): Promise<string> {
  try {
    const [configs, links] = await Promise.all([mcpService.loadServerConfigs(), listLinks()]);
    return (Array.isArray(configs) && shownServerNames(configs, links).get(key)) || key;
  } catch {
    return key;
  }
}

export async function makeUsableHere(machineId: string, request: FleetUseRequest): Promise<FleetUseResult> {
  const link = await getLink(machineId);
  if (!link || link.revokedAt) throw FleetError.of('NOT_LINKED', 'This machine is not linked.', { action: 'Link it on the Fleet page first.' });
  const scope = request.kind === 'tool-server' ? 'tools' : 'models';
  if (!link.scopesHeld.includes(scope)) {
    throw FleetError.of('SCOPE_DENIED', `${link.card.name} does not let this machine use its ${request.kind === 'tool-server' ? 'tool servers' : 'models and agents'}.`, {
      action: `On ${link.card.name}, open Fleet and allow "${scope}" for this machine.`,
    });
  }
  const offers = await machineOffers(machineId);
  const machineName = linkName(link);

  if (request.kind === 'tool-server') {
    const server = offers.tools.find(tool => tool.name === request.id) ?? offers.tools.find(tool => same(tool.name, request.id));
    if (!server) {
      throw FleetError.of('INVALID_REQUEST', `${machineName} has no tool server called "${request.id}".`, { action: 'Pick one from that machine\'s list.' });
    }
    const { key, updated } = await saveServerHere(link, server.name);
    recordFleetEvent({ kind: 'rpc', toMachineId: machineId, text: `Tool server "${server.name}" of ${machineName} is now usable here.` });
    return { kind: request.kind, machineId, localId: key, name: await shownNameOf(key), updated };
  }

  const offered = findOffered(offers, request.kind, request.id);
  if (!offered) {
    throw FleetError.of('INVALID_REQUEST', `${machineName} has no ${KIND_WORDS[request.kind]} called "${request.id}".`, {
      action: 'Pick one from that machine\'s list.',
    });
  }
  const id = `fleet:${machineId}:${shortHash(offered.callAs)}`;
  const models = await modelService.loadModels();
  const existing = models.find(model => model.id === id);
  const displayName = distinctName(fleetModelName(offered.name, machineName), machineId, id, models);
  const chosenName = existing?.displayName && !hasAutomaticFleetName(existing, [machineName, link.card.name])
    ? existing.displayName : undefined;
  await withNewRelayToken(machineId, { workspace: getCurrentWorkspace(), kind: 'model', id }, async token => {
    const { description, ...kept } = existing ?? ({} as Partial<Model>);
    const model: Model = {
      ...kept,
      ...(description && !isAutomaticFleetDescription(description) ? { description } : {}),
      id,
      name: offered.callAs,
      displayName: chosenName ?? displayName,
      provider: FLEET_MODEL_PROVIDER,
      adapter: FLEET_MODEL_PROVIDER,
      baseUrl: relayBase(machineId),
      supportsTools: true,
      fleet: { machineId, offered: offered.name, callAs: offered.callAs, kind: request.kind === 'agent' ? 'agent' : 'model', shownAs: displayName },
      ApiKey: token,
    };
    const saved = existing ? await modelService.updateModel(model) : await modelService.addModel(model);
    if (!saved.success) {
      throw FleetError.of('INVALID_REQUEST', 'The model could not be added here.', { detail: saved.error });
    }
  });
  recordFleetEvent({ kind: 'rpc', toMachineId: machineId, text: `${displayName} is now usable here.` });
  return { kind: request.kind, machineId, localId: id, name: displayName, updated: Boolean(existing) };
}

// ---------- Relays ----------

/** Waits up to 30 minutes for the first byte: an agent that answers without streaming only speaks at its end. */
export const RELAY_FIRST_BYTE_MS = 30 * 60_000;

const PASS_REQUEST_HEADERS = ['content-type', 'accept', 'mcp-session-id', 'mcp-protocol-version', 'last-event-id'];
const PASS_RESPONSE_HEADERS = ['content-type', 'cache-control', 'mcp-session-id', 'mcp-protocol-version', 'x-accel-buffering'];

function pickHeaders(source: Headers, names: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of names) {
    const value = source.get(name);
    if (value !== null) out[name] = value;
  }
  for (const [name, value] of source.entries()) if (name.startsWith('mcp-') && !(name in out)) out[name] = value;
  return out;
}

/** Passes one request to `path` on the machine and streams its answer back unchanged. */
export async function relay(machineId: string, request: Request, path: string): Promise<Response> {
  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
  const body = hasBody ? new Uint8Array(await request.arrayBuffer()) : undefined;
  const answer = await fleetFetch(machineId, path, {
    method: request.method,
    headers: pickHeaders(request.headers, PASS_REQUEST_HEADERS),
    ...(body && body.byteLength > 0 ? { body } : {}),
    signal: request.signal,
    timeoutMs: RELAY_FIRST_BYTE_MS,
  });
  return new Response(answer.body, { status: answer.status, headers: pickHeaders(answer.headers, PASS_RESPONSE_HEADERS) });
}

export function relayMcpPath(server: string): string {
  if (!server || server.length > 128 || /[\u0000-\u001f/\\]/.test(server)) {
    throw FleetError.of('INVALID_REQUEST', 'That is not a tool server name.');
  }
  return `/mcp-proxy/${encodeURIComponent(server)}`;
}
