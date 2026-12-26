import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import type { EnvVarValue, MCPServerConfig } from '@/shared/types/mcp';
import { settingsToSave } from '@/shared/config/savedSettings';
import { StorageKey } from '@/shared/types/storage';
import { decryptApiKey } from '@/backend/services/model/encryption';
import { isEncryptedValue, isGlobalReference, isSecretKey } from '@/backend/services/sharedItems/secrets';
import { FLOW_FIELDS } from '@/backend/services/sharedItems/teamCopy';
import { FleetError } from './errors';

/**
 * How a record looks on its way to another of the person's machines (#1887).
 *
 * Unlike a team copy, the target is the same person's own FLUJO, so with "with secrets" keys, tokens and
 * passwords travel in plain text over the signed fleet link and the receiver encrypts them with its own key.
 * Without it every secret value is left out and listed. Things that only make sense on this machine (folders,
 * host grants, the tool server's live sign-in, a credential held by another owner) never travel.
 */

export interface Shaped<T> {
  data: T;
  /** The secrets inside `data`, in plain words. */
  secrets: string[];
  leftOut: string[];
}

/** `'as-stored'`: every secret stays as this machine keeps it, which only this machine can open. */
export type WithSecrets = boolean | 'as-stored';

class Names {
  readonly list: string[] = [];
  add(what: string): void {
    if (!this.list.includes(what)) this.list.push(what);
  }
}

async function openSecret(value: string, what: string, withSecrets: WithSecrets): Promise<string> {
  if (withSecrets === 'as-stored' || (!isEncryptedValue(value) && !value.startsWith('encrypted:'))) return value;
  const plain = await decryptApiKey(value);
  if (plain === null) {
    throw FleetError.of('INTERNAL', `The ${what} cannot be opened on this machine, so it cannot be copied.`, {
      action: 'Unlock FLUJO, or enter the value again, then copy once more.',
    });
  }
  return plain;
}

/** A model, with its key in plain text only when `withSecrets`. */
export async function shapeModel(model: Model, withSecrets: WithSecrets): Promise<Shaped<Model>> {
  const leftOut = new Names();
  const secrets = new Names();
  const { ownerCredentialBinding, ...rest } = model;
  if (ownerCredentialBinding) leftOut.add('Sign-in of the model (it belongs to another account)');
  const key = model.ApiKey ?? '';
  let apiKey = '';
  if (!key) apiKey = '';
  else if (isGlobalReference(key)) apiKey = key;
  else if (withSecrets) {
    apiKey = await openSecret(key, `key of the model "${model.displayName || model.name}"`, withSecrets);
    if (apiKey) secrets.add('API key');
  } else leftOut.add('API key');
  const baseUrl = model.baseUrl && shapeAddressLogin(model.baseUrl, withSecrets, leftOut, secrets);
  return {
    data: { ...rest, ApiKey: apiKey, ...(baseUrl === undefined ? {} : { baseUrl }) },
    secrets: secrets.list,
    leftOut: leftOut.list,
  };
}

/** An address with a user name or password inside: kept, and counted as a secret, only `withSecrets`. */
function shapeAddressLogin(address: string, withSecrets: WithSecrets, leftOut: Names, secrets: Names): string {
  let url: URL;
  try { url = new URL(address); } catch { return address; }
  if (!url.username && !url.password) return address;
  (withSecrets ? secrets : leftOut).add('User name and password inside the address');
  if (withSecrets) return address;
  url.username = '';
  url.password = '';
  return url.toString();
}

/** Fields that only make sense on this machine, or hold a live sign-in. */
const MCP_LOCAL_ONLY = [
  'rootPath', 'cwd', 'stderr', 'hostPathAccess', 'exposeAsMcpServer', 'installedByItself', 'formerNames', 'nameSince', 'roots', 'runtimeHomeMode', 'isolation',
  'trustedHost', 'authProvider', 'eventSourceInit', 'requestInit', 'fetch', 'sessionId', 'oauthClientInformation',
  'oauthTokens', 'oauthCodeVerifier', 'oauthState', 'oauthStateWorkspace', 'oauthStateCreatedAt',
  'oauthStateDiscovery', 'authorizationUrl',
] as const;

async function shapeValues(record: unknown, label: string, withSecrets: WithSecrets, leftOut: Names, secrets: Names): Promise<Record<string, EnvVarValue> | undefined> {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return undefined;
  const out: Record<string, EnvVarValue> = {};
  for (const [key, raw] of Object.entries(record as Record<string, unknown>)) {
    const entry = raw && typeof raw === 'object' && !Array.isArray(raw)
      ? raw as { value?: unknown; metadata?: { isSecret?: unknown } } : null;
    const value = typeof (entry ? entry.value : raw) === 'string' ? (entry ? entry.value : raw) as string : '';
    const secret = entry?.metadata?.isSecret === true || isSecretKey(key) || isEncryptedValue(value) || value.startsWith('encrypted:');
    if (!secret) {
      out[key] = entry ? { value, metadata: { isSecret: false } } : value;
      continue;
    }
    if (!value || isGlobalReference(value)) {
      out[key] = { value, metadata: { isSecret: true } };
      continue;
    }
    if (!withSecrets) {
      out[key] = { value: '', metadata: { isSecret: true } };
      leftOut.add(`${label} ${key}`);
      continue;
    }
    out[key] = { value: await openSecret(value, `${label.toLowerCase()} ${key}`, withSecrets), metadata: { isSecret: true } };
    secrets.add(`${label} ${key}`);
  }
  return out;
}

/** A tool server config with its environment and headers; secret values in plain text only when `withSecrets`. */
export async function shapeServer(config: MCPServerConfig, withSecrets: WithSecrets): Promise<Shaped<Record<string, unknown>>> {
  const leftOut = new Names();
  const secrets = new Names();
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config)) {
    if ((MCP_LOCAL_ONLY as readonly string[]).includes(key) || typeof value === 'function' || value === undefined) continue;
    copy[key] = structuredClone(value);
  }
  if ('oauthTokens' in config && config.oauthTokens) leftOut.add('Sign-in of the tool server (sign in again on that machine)');
  if (typeof copy.serverUrl === 'string' && copy.serverUrl) {
    copy.serverUrl = shapeAddressLogin(copy.serverUrl, withSecrets, leftOut, secrets);
  }
  if (copy.env !== undefined) copy.env = await shapeValues(copy.env, 'Environment variable', withSecrets, leftOut, secrets);
  if (copy.headers !== undefined) copy.headers = await shapeValues(copy.headers, 'Header', withSecrets, leftOut, secrets);
  if (copy.launch && typeof copy.launch === 'object') {
    const launch = copy.launch as Record<string, unknown>;
    delete launch.cwd;
    if (launch.env !== undefined) launch.env = await shapeValues(launch.env, 'Start-up environment variable', withSecrets, leftOut, secrets);
  }
  if (typeof copy.oauthClientSecret === 'string' && copy.oauthClientSecret && !isGlobalReference(copy.oauthClientSecret)) {
    if (withSecrets) {
      copy.oauthClientSecret = await openSecret(copy.oauthClientSecret, 'OAuth client secret', withSecrets);
      secrets.add('OAuth client secret');
    } else {
      delete copy.oauthClientSecret;
      leftOut.add('OAuth client secret');
    }
  }
  return { data: copy, secrets: secrets.list, leftOut: leftOut.list };
}

/** A setting's value as every version of FLUJO reads it. */
export function shapeSetting(key: StorageKey, value: unknown): unknown {
  return key === StorageKey.SPEECH_SETTINGS ? settingsToSave(value) : value;
}

/** A flow (agent): settings as they are; dates, Persona ownership and frozen Persona closures stay here. */
export function shapeFlow(flow: Flow): Shaped<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(flow)) {
    const rule = (FLOW_FIELDS as Record<string, string>)[key];
    if (rule === undefined || rule === 'drop' || value === undefined) continue;
    out[key] = structuredClone(value);
  }
  return { data: out, secrets: [], leftOut: [] };
}
