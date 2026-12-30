import { isA2AModel } from '@/shared/a2aModels';
import { isFleetModel, type AiPayment } from '@/shared/fleetModels';
import { keyDestinationName } from './keyDestination';
import { isOwnerCredentialBoundModel, type Model } from './model';
import { passedOnTo } from './passedOn';
import { PROVIDER_INFO, getProviderProfile, resolveModelAdapter, type ModelProvider } from './provider';
import { serviceNameOf } from './serviceNames';

/** Where an AI runs and who pays for it, as far as its settings say. */
export type Connection =
  | { kind: 'order'; first?: Model; then?: Model }
  | { kind: 'machine'; name?: string; payment?: AiPayment }
  | { kind: 'agent' }
  | { kind: 'here' }
  | { kind: 'ownServer'; name: string }
  /** An Ollama of the person is asked, and a service on the internet answers. */
  | { kind: 'cloud'; name: string }
  | { kind: 'plan'; plan: 'claude' | 'chatgpt' | 'google' }
  | { kind: 'key'; service: string; isMissing: boolean };

const THIS_COMPUTER = /^(?:localhost|127(?:\.\d+){3}|\[::1\]|0\.0\.0\.0|host\.docker\.internal)$/i;
const HOME_NETWORK = /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)|^[^.:]+$|\.(?:local|lan|home|internal)$/i;

const hostOf = (address?: string): string => address && URL.canParse(address) ? new URL(address).hostname : '';

export function mayAskOllama(
  model: Pick<Model, 'provider' | 'baseUrl'> & Partial<Pick<Model, 'fallbackPolicy' | 'fleet' | 'a2a'>>,
): boolean {
  if (model.provider !== 'ollama' || model.fallbackPolicy || isFleetModel(model as Model) || isA2AModel(model as Model)) return false;
  const host = hostOf(model.baseUrl);
  return Boolean(host) && host !== 'ollama.com';
}

export function connectionOf(model: Model, models: readonly Model[] = []): Connection {
  if (model.fallbackPolicy) {
    const [first, then] = model.fallbackPolicy.modelIds.map(id => models.find(item => item.id === id)).filter(item => item !== undefined);
    return { kind: 'order', first, then };
  }
  if (isFleetModel(model)) {
    const { offered, shownAs, payment } = model.fleet ?? {};
    const name = offered && shownAs?.startsWith(`${offered} · `) ? shownAs.slice(offered.length + 3) : undefined;
    return { kind: 'machine', name, payment };
  }
  if (isA2AModel(model)) return { kind: 'agent' };
  const hasKey = Boolean(model.ApiKey?.trim());
  const adapter = resolveModelAdapter(model.provider, model.adapter);
  if (adapter === 'claude-cli') return { kind: 'plan', plan: 'claude' };
  if (adapter === 'codex-cli' && !hasKey) return { kind: 'plan', plan: 'chatgpt' };
  if (adapter === 'antigravity-cli') return hasKey ? { kind: 'key', service: 'Google', isMissing: false } : { kind: 'plan', plan: 'google' };

  const host = hostOf(model.baseUrl);
  const isHere = THIS_COMPUTER.test(host);
  const isNear = isHere || (host !== '' && HOME_NETWORK.test(host));
  if (model.provider !== 'litellm' && (isNear || (model.provider === 'ollama' && host !== 'ollama.com'))) {
    const name = passedOnTo(model);
    if (name) return { kind: HOME_NETWORK.test(name) ? 'ownServer' : 'cloud', name };
    return isHere ? { kind: 'here' } : { kind: 'ownServer', name: host || 'Ollama' };
  }
  const named = model.provider && model.provider !== 'openai' ? serviceNameOf(model.provider) : undefined;
  const place = keyDestinationName(model);
  return {
    kind: 'key',
    service: named ?? (place === 'api.openai.com' ? 'OpenAI' : place),
    isMissing: !hasKey && !isOwnerCredentialBoundModel(model),
  };
}

/** An AI of the person's own computer or network: its server is asked with any key, so nobody has to enter one. */
export const needsNoKey = (model: Model): boolean =>
  ['here', 'ownServer', 'cloud'].includes(connectionOf(model).kind) && !isOwnerCredentialBoundModel(model);

/** What is sent as the key to a server that needs none. */
export const ANY_KEY = 'ollama';

/** Who pays for an AI, as other machines are told: never whose key or which address. */
export function paymentOf(model: Model, models: readonly Model[]): AiPayment | undefined {
  const connection = connectionOf(model, models);
  switch (connection.kind) {
    case 'order': return connection.first && paymentOf(connection.first, []);
    case 'plan': return connection.plan;
    case 'key': case 'cloud': return 'perUse';
    case 'here': return 'nothing';
    default: return undefined;
  }
}

/** These answer where the person runs them, so nobody but the person knows the address. */
const OWN_SERVERS: readonly (ModelProvider | undefined)[] = ['azure', 'ollama', 'litellm'];

/** The address of a service that has only one. */
export function knownAddressOf({ provider, adapter }: Pick<Model, 'provider' | 'adapter'>): string | undefined {
  if (!provider || OWN_SERVERS.includes(provider)) return undefined;
  const profile = getProviderProfile(provider, adapter);
  return (profile.provider === provider ? profile.baseUrl : PROVIDER_INFO[provider]?.baseUrl) || undefined;
}

/** What a person has to enter before the AI can answer. */
export function missingOf(model: Model): 'address' | 'key' | undefined {
  if (!model.fallbackPolicy && OWN_SERVERS.includes(model.provider) && !model.baseUrl?.trim()) return 'address';
  const connection = connectionOf(model);
  return connection.kind === 'key' && connection.isMissing ? 'key' : undefined;
}
