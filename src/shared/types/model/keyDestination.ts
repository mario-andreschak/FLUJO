import { resolveModelAdapter, type ModelAdapter, type ModelProvider } from './provider';

/** The settings of a model that decide where its key goes. */
export interface KeyDestination {
  provider?: ModelProvider;
  adapter?: ModelAdapter;
  baseUrl?: string;
}

/** Where an adapter sends the key when the model has no address of its own. */
const DEFAULT_ADDRESS: Record<ModelAdapter, string> = {
  openai: 'https://api.openai.com',
  'openai-responses': 'https://api.openai.com',
  'openrouter-agent': 'https://openrouter.ai',
  azure: '',
  gemini: 'https://generativelanguage.googleapis.com',
  anthropic: 'https://api.anthropic.com',
  'claude-cli': 'Claude Code',
  'codex-cli': 'https://api.openai.com',
  'antigravity-cli': 'Antigravity',
  fleet: '',
  a2a: '',
};

/** These send the key to their own service even when the model has an address. */
const USES_OWN_SERVICE: readonly ModelAdapter[] = ['gemini', 'claude-cli', 'antigravity-cli'];

function originOf(address: string): string {
  try {
    const url = new URL(address);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return address;
    return `${url.protocol}//${url.hostname.replace(/\.$/, '')}${url.port ? `:${url.port}` : ''}`;
  } catch {
    return address;
  }
}

function originsFor({ provider, adapter, baseUrl }: KeyDestination): string[] {
  const resolved = resolveModelAdapter(provider, adapter);
  const own = baseUrl?.trim();
  const service = !own || USES_OWN_SERVICE.includes(resolved) ? [DEFAULT_ADDRESS[resolved]] : [];
  return [...(own ? [own] : []), ...service].map(originOf);
}

/** A key saved for one origin (scheme, host, port) and provider goes to no other. */
export function sameKeyDestination(saved: KeyDestination, wanted: KeyDestination): boolean {
  if (saved.provider && wanted.provider && saved.provider !== wanted.provider) return false;
  const [from, to] = [originsFor(saved), originsFor(wanted)];
  return to.every(origin => from.includes(origin)) && from.every(origin => to.includes(origin));
}

/** Every place a key goes to, as a person reads it. */
export function keyDestinationNames(wanted: KeyDestination): string[] {
  return [...new Set(originsFor(wanted).filter(Boolean).map(origin => origin.replace(/^https:\/\//, '')))];
}

/** The place a key was saved for, as a person reads it. */
export function keyDestinationName(saved: KeyDestination): string {
  return keyDestinationNames(saved)[0] ?? '';
}
