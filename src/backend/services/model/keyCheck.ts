import type { KeyCheck, KeyService } from '@/shared/types/model/keyCheck';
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

/** Asks a service whether it knows a key, before anything is saved. One that cannot be reached now refuses nothing. */
export async function checkKey(service: KeyService, apiKey: string, signal?: AbortSignal): Promise<KeyCheck> {
  const { address, refuses } = SERVICES[service];
  const headers = headersFor(SERVICES[service], apiKey);
  if (!headers) return { isRefused: true, ais: [] };
  try {
    const answer = await fetch(address, { headers, redirect: 'error', cache: 'no-store', signal });
    const body = await answer.text();
    if (answer.ok) return { isRefused: false, ais: namesIn(body) };
    log.info('A service did not accept the question about a key.', { service, status: answer.status });
    return { isRefused: refuses(answer.status, body), ais: [] };
  } catch {
    log.info('A service could not be asked about a key.', { service });
    return { isRefused: false, ais: [] };
  }
}
