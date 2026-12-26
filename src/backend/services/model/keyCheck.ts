import { isKeyService, type KeyAnswer, type KeyCheck, type KeyService } from '@/shared/types/model/keyCheck';
import type { Model } from '@/shared/types/model';
import { resolveModelAdapter } from '@/shared/types/model/provider';
import { propertyOf } from '@/shared/utils/records';
import { createLogger } from '@/utils/logger';
import { ANTHROPIC_API_VERSION } from './adapters/anthropicApiVersion';

const log = createLogger('backend/services/model/keyCheck');

interface Service {
  /** The cheapest page that needs the key. Where the service has one, it lists its AIs. */
  address: string;
  headers: (key: string) => Record<string, string>;
  /** How it says that it does not know a key. Others mean something else, for example a key that may not list AIs. */
  refuses: (status: number, body: string) => boolean;
}

const bearer = (key: string) => ({ Authorization: `Bearer ${key}` });
const unknown = (status: number) => status === 401;

const SERVICES: Record<KeyService, Service> = {
  anthropic: {
    address: 'https://api.anthropic.com/v1/models?limit=1000',
    headers: key => ({ 'x-api-key': key, 'anthropic-version': ANTHROPIC_API_VERSION }),
    refuses: unknown,
  },
  openai: {
    address: 'https://api.openai.com/v1/models',
    headers: bearer,
    refuses: (status, body) => unknown(status) && body.includes('invalid_api_key'),
  },
  openrouter: { address: 'https://openrouter.ai/api/v1/key', headers: bearer, refuses: unknown },
  requesty: {
    address: 'https://router.requesty.ai/v1/models',
    headers: bearer,
    refuses: status => status === 401 || status === 403,
  },
  gemini: {
    address: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000',
    headers: key => ({ 'x-goog-api-key': key }),
    refuses: (status, body) => unknown(status) || body.includes('API_KEY_INVALID'),
  },
};

/** Nothing for a text that can never be a key, such as one copied from a list that shortens it with "…". */
function headersFor(service: Service, apiKey: string): Headers | undefined {
  try {
    return new Headers(service.headers(apiKey));
  } catch {
    return undefined;
  }
}

function namesIn(body: string): string[] {
  const answer: unknown = JSON.parse(body);
  const listed = propertyOf(answer, 'data') ?? propertyOf(answer, 'models');
  if (!Array.isArray(listed)) return [];
  return listed.flatMap(ai => {
    const name = propertyOf(ai, 'id') ?? propertyOf(ai, 'name');
    return typeof name === 'string' ? [name.replace(/^models\//, '')] : [];
  });
}

async function ask(service: Service, apiKey: string, signal?: AbortSignal): Promise<{ answer: KeyAnswer; ais: string[] }> {
  const headers = headersFor(service, apiKey);
  if (!headers) return { answer: 'refused', ais: [] };
  try {
    const response = await fetch(service.address, { headers, redirect: 'error', cache: 'no-store', signal });
    const body = await response.text();
    if (response.ok) return { answer: 'works', ais: namesIn(body) };
    log.info('A service did not accept the question about a key.', { address: service.address, status: response.status });
    return { answer: service.refuses(response.status, body) ? 'refused' : 'unknown', ais: [] };
  } catch {
    log.info('A service could not be asked about a key.', { address: service.address });
    return { answer: 'unknown', ais: [] };
  }
}

/** Asks a service whether it knows a key, before anything is saved. One that cannot be reached now refuses nothing. */
export async function checkKey(service: KeyService, apiKey: string, signal?: AbortSignal): Promise<KeyCheck> {
  const { answer, ais } = await ask(SERVICES[service], apiKey, signal);
  return { isRefused: answer === 'refused', ais };
}

const withPath = (address: string, path: string) => `${address.replace(/\/+$/, '')}${path}`;

/** Where the key of an AI goes, and nowhere else. Nothing for programs that sign in by themselves. */
function serviceOf({ provider, adapter: saved, baseUrl = '', azureApiVersion }: Model): Service | undefined {
  const adapter = resolveModelAdapter(provider, saved);
  if (adapter === 'codex-cli') return SERVICES.openai;
  if (adapter === 'gemini' || adapter === 'antigravity-cli') return SERVICES.gemini;
  if (adapter === 'claude-cli' || !URL.canParse(baseUrl)) return undefined;
  const { origin } = new URL(baseUrl);
  if (isKeyService(provider) && new URL(SERVICES[provider].address).origin === origin) return SERVICES[provider];
  if (adapter === 'azure') {
    const address = `${origin}/openai/models?api-version=${encodeURIComponent(azureApiVersion ?? '')}`;
    return { address, headers: key => ({ 'api-key': key }), refuses: unknown };
  }
  return { address: withPath(baseUrl, '/models'), headers: adapter === 'anthropic' ? SERVICES.anthropic.headers : bearer, refuses: unknown };
}

const answersWithoutKey = async ({ address }: Service, signal?: AbortSignal) =>
  (await fetch(address, { redirect: 'error', cache: 'no-store', signal })).ok;

/** Asks the service of a saved AI about its key without using the AI. Some list their AIs to everybody, which says nothing. */
export async function checkKeyOf(model: Model, apiKey: string, signal?: AbortSignal): Promise<KeyAnswer> {
  const service = serviceOf(model);
  if (!service) return 'unknown';
  const { answer } = await ask(service, apiKey, signal);
  if (answer !== 'works' || Object.values(SERVICES).includes(service)) return answer;
  return await answersWithoutKey(service, signal).catch(() => true) ? 'unknown' : 'works';
}
