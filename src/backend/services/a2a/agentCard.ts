import { randomUUID } from 'node:crypto';
import type { A2AAgentCard, A2AAgentSkill } from '@/shared/types/a2a';
import { A2ACallError, a2aRequest, readWhole } from './transport';
import { spokenVersion } from './versions';

const CARD_WAIT_MS = 15_000;

export interface CardOptions {
  authToken?: string;
  fetcher?: typeof fetch;
  signal?: AbortSignal;
  /** Another address the person already agreed to for this agent; its access key goes there. */
  confirmedOrigin?: string;
}

/** The card names an address the person did not enter. Nothing was sent there; the person decides. */
export class A2AOtherAddressError extends Error {
  readonly code = 'a2a_other_address';
  constructor(readonly address: string) {
    super(`This agent answers at ${address}, not at the address you entered. FLUJO has not sent anything there yet.`);
    this.name = 'A2AOtherAddressError';
  }
}

/** The address the person has to agree to, when that is why an agent could not be connected. */
export function otherAddress(error: unknown): { code: string; address: string } | undefined {
  return error instanceof A2AOtherAddressError ? { code: error.code, address: error.address } : undefined;
}

export function agentAddress(raw: string): URL {
  const typed = raw.trim();
  let parsed: URL | undefined;
  try {
    parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `http://${typed}`);
  } catch { /* told below */ }
  if (!typed || !parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
    throw new Error(`"${raw}" is not an address. Enter the address of the agent, such as https://agents.example.com.`);
  }
  return parsed;
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const records = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isRecord) : []);
const JSON_RPC = 'JSONRPC';

function skillsOf(raw: unknown): A2AAgentSkill[] {
  return records(raw)
    .filter((skill) => typeof skill.id === 'string' && typeof skill.name === 'string')
    .map((skill) => ({
      id: String(skill.id),
      name: String(skill.name),
      description: typeof skill.description === 'string' ? skill.description : '',
      tags: strings(skill.tags),
      ...(Array.isArray(skill.examples) ? { examples: strings(skill.examples) } : {}),
      ...(strings(skill.inputModes).length ? { inputModes: strings(skill.inputModes) } : {}),
    }));
}

interface NamedAddress { url: string; transport: string; version: string; tenant?: string }

/**
 * Every address a card names, the one the agent prefers first: protocol 1.0 has `supportedInterfaces` with a version
 * each, protocol 0.3 has `url` and `additionalInterfaces`.
 */
function addressesOf(card: Record<string, unknown>): NamedAddress[] {
  const older = '0.3';
  return [
    ...records(card.supportedInterfaces).map(({ url, protocolBinding, protocolVersion, tenant }) => ({ url, transport: protocolBinding, version: protocolVersion, tenant })),
    { url: card.url, transport: card.preferredTransport ?? JSON_RPC, version: spokenVersion(card.protocolVersion) ?? older },
    ...records(card.additionalInterfaces).map(({ url, transport }) => ({ url, transport, version: older })),
  ].flatMap(({ url, transport, version, ...more }) => (typeof url === 'string' && url.trim() ? [{
    url: url.trim(),
    transport: String(transport),
    version: String(version),
    ...('tenant' in more && typeof more.tenant === 'string' && more.tenant ? { tenant: more.tenant } : {}),
  }] : []));
}

/** The first address that speaks JSON-RPC in a version FLUJO knows. */
function jsonRpcAddress(card: Record<string, unknown>, cardUrl: string): Pick<A2AAgentCard, 'url' | 'protocolVersion' | 'tenant'> {
  const addresses = addressesOf(card);
  const jsonRpc = addresses.filter(({ transport }) => transport === JSON_RPC);
  const spoken = jsonRpc.find(({ version }) => spokenVersion(version));
  if (!spoken) {
    if (jsonRpc.length) throw new Error(`This agent only speaks version ${jsonRpc[0].version} of the A2A protocol. FLUJO speaks 0.3 and 1.0, which the maker of the agent can switch on beside it.`);
    if (addresses.length) throw new Error(`This agent only speaks ${addresses[0].transport}. FLUJO needs an agent that speaks JSON-RPC.`);
    throw new Error('The agent\'s card does not say where the agent answers.');
  }
  const parsed = new URL(spoken.url, cardUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('The agent\'s card names an address that is not a web address.');
  return { url: parsed.toString(), protocolVersion: spoken.version, ...(spoken.tenant ? { tenant: spoken.tenant } : {}) };
}

export function readAgentCard(raw: unknown, cardUrl: string): A2AAgentCard {
  if (!isRecord(raw)) throw new Error('There is no agent card.');
  if (typeof raw.name !== 'string' || !raw.name.trim()) throw new Error('The agent\'s card has no name.');
  const capabilities = isRecord(raw.capabilities) ? raw.capabilities : {};
  return {
    ...jsonRpcAddress(raw, cardUrl),
    name: raw.name.trim(),
    description: typeof raw.description === 'string' ? raw.description : '',
    preferredTransport: JSON_RPC,
    version: typeof raw.version === 'string' && raw.version.trim() ? raw.version.trim() : '0.0.0',
    capabilities: {
      streaming: Boolean(capabilities.streaming),
      pushNotifications: Boolean(capabilities.pushNotifications),
      stateTransitionHistory: Boolean(capabilities.stateTransitionHistory),
    },
    defaultInputModes: Array.isArray(raw.defaultInputModes) ? strings(raw.defaultInputModes) : ['text'],
    defaultOutputModes: Array.isArray(raw.defaultOutputModes) ? strings(raw.defaultOutputModes) : ['text'],
    skills: skillsOf(raw.skills),
  };
}

function waiting(signal: AbortSignal | undefined): AbortSignal {
  const limit = AbortSignal.timeout(CARD_WAIT_MS);
  return signal ? AbortSignal.any([signal, limit]) : limit;
}

/** Whether an agent answers at `address`: it is asked for a task that does not exist, which starts nothing. */
async function answersAt(address: URL, options: CardOptions): Promise<boolean> {
  try {
    const response = await a2aRequest(address.toString(), {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: randomUUID(), method: 'tasks/get', params: { id: randomUUID() } }),
      signal: waiting(options.signal),
    }, options);
    const answer: unknown = JSON.parse(await readWhole(response));
    return isRecord(answer) && answer.jsonrpc === '2.0';
  } catch (error) {
    return error instanceof A2ACallError && error.rpcCode !== undefined;
  }
}

/**
 * Where the agent is asked. Agents behind a proxy often write an inner name, or http for https, into their card: when
 * the address the person entered answers too, that one is used. Any other address is the person's decision, because the
 * access key would go there.
 */
async function endpointFor(card: A2AAgentCard, cardUrl: string, options: CardOptions): Promise<string> {
  const named = new URL(card.url);
  const entered = new URL(cardUrl);
  if (named.origin === entered.origin || named.origin === options.confirmedOrigin) return card.url;
  const here = new URL(`${named.pathname}${named.search}`, entered.origin);
  if (await answersAt(here, options)) return here.toString();
  throw new A2AOtherAddressError(named.toString());
}

export interface DiscoveredAgent {
  card: A2AAgentCard;
  cardUrl: string;
  endpointUrl: string;
}

/** Reads the card of the agent at an address: the address itself when it names a card, and the usual places there. */
export async function discoverA2AAgentCard(typed: string, options: CardOptions = {}): Promise<DiscoveredAgent> {
  const base = agentAddress(typed);
  const path = base.pathname.replace(/\/+$/, '');
  const usual = ['/.well-known/agent-card.json', '/.well-known/agent.json', '/v1/a2a/card'].map((place) => new URL(place, base.origin).toString());
  const places = [...new Set(path.endsWith('.json') || path.endsWith('/card') ? [base.toString(), ...usual] : [...usual, base.toString()])];
  let firstProblem: string | undefined;
  for (const cardUrl of places) {
    let card: A2AAgentCard;
    try {
      const response = await a2aRequest(cardUrl, { method: 'GET', headers: { accept: 'application/json' }, signal: waiting(options.signal) }, options);
      card = readAgentCard(JSON.parse(await readWhole(response)), cardUrl);
    } catch (error) {
      options.signal?.throwIfAborted();
      firstProblem ??= error instanceof Error ? error.message : String(error);
      if (error instanceof A2ACallError && error.failure === 'not-delivered') break;
      continue;
    }
    return { card, cardUrl, endpointUrl: await endpointFor(card, cardUrl, options) };
  }
  throw new Error(`No agent was found at ${base.origin}. ${firstProblem ?? ''}`.trim());
}
