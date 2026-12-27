import path from 'node:path';
import isEqual from 'lodash/isEqual';
import pick from 'lodash/pick';
import { isInside } from '@/backend/services/mcp/internal/confinement';
import { runtimeEnvironmentKeys, shippedDescriptorForConfig, shippedServerEnv } from '@/backend/services/mcp/shippedServers';
import { isGlobalReference } from '@/backend/services/sharedItems/secrets';
import { decryptApiKey } from '@/backend/services/model/encryption';
import { appWithoutSecrets, Missing, scrubUrl } from '@/backend/services/sharedItems/withoutSecrets';
import type { MCPServerConfig, MCPStdioConfig, MCPStreamableConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';
import { ANY_KEY, needsNoKey } from '@/shared/types/model/connection';
import { plainMcpValues } from '@/utils/mcp/values';
import { getWorkspaceDataDir } from '@/utils/workspace';

/** Ordinary exports omit credential stores and executable server files. */
export const ORDINARY_BACKUP_SELECTIONS = ['models', 'mcpServers', 'flows', 'automations', 'chatHistory', 'settings', 'globalEnvVars'] as const;

const credentialFields = new Set([
  'apikey', 'password', 'passphrase', 'secret', 'token', 'accesstoken', 'refreshtoken',
  'clientsecret', 'oauthclientsecret', 'oauthclientinformation', 'oauthtokens',
  'oauthcodeverifier', 'authorization', 'cookie', 'privatekey', 'encryptionkey',
  'baseurl',
]);

/**
 * Strip structured credential material, including legacy failed-encryption
 * envelopes and the name and password at the start of an address. User-authored text is preserved and still needs review before
 * sharing; this is not a classifier for secrets embedded in prose or code.
 */
export function redactBackupCredentials(value: unknown): unknown {
  if (typeof value === 'string') {
    return /^(encrypted:|encrypted_failed:)/.test(value) ? undefined : value.replace(/^(https?:\/\/)[^/?#\s]*@/i, '$1');
  }
  if (Array.isArray(value)) return value.map(redactBackupCredentials).filter(item => item !== undefined);
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  const secret = record.metadata && typeof record.metadata === 'object'
    && (record.metadata as Record<string, unknown>).isSecret === true;
  const result: [string, unknown][] = [];
  for (const [key, item] of Object.entries(record)) {
    if (credentialFields.has(key.replace(/[_-]/g, '').toLowerCase()) || (secret && key === 'value')) continue;
    const sanitized = redactBackupCredentials(item);
    if (sanitized !== undefined) result.push([key, sanitized]);
  }
  return Object.fromEntries(result);
}

/** What an ordinary export writes for every variable: its name only, never its value. */
export const WITHHELD_VARIABLE = Object.freeze({ value: '', metadata: Object.freeze({ isSecret: true }) });

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

function isWithheldVariable(entry: unknown): boolean {
  const record = asRecord(entry);
  return record.value === '' && asRecord(record.metadata).isSecret === true;
}

/**
 * Restoring variables never loses a value. Exports carry names only, so a
 * withheld entry keeps the value stored under that name, and stored variables
 * the archive does not list stay as they are. A withheld name that is not
 * stored yet is added empty, so the user sees it still needs a value. Values
 * from older archives that still carried them are restored.
 */
export function mergeRestoredVariables(current: unknown, archived: unknown): Record<string, unknown> {
  const stored = asRecord(current);
  const merged: Record<string, unknown> = {};
  const put = (name: string, entry: unknown) => Object.defineProperty(merged, name, { value: entry, enumerable: true, writable: true, configurable: true });
  for (const [name, entry] of Object.entries(stored)) put(name, entry);
  for (const [name, entry] of Object.entries(asRecord(archived))) {
    if (!(isWithheldVariable(entry) && Object.hasOwn(stored, name))) put(name, entry);
  }
  return merged;
}

const hasNoSecret = (address: string): boolean => {
  const missing = new Missing();
  scrubUrl(address, '', missing);
  return missing.list.length === 0;
};

export type ModelInBackup = Partial<Model> & { keyWasSet?: true };

/** An AI without its key. The name of a shared key and an address without a secret in it come along. */
function modelForBackup(entry: unknown, keyWasSet = false): ModelInBackup {
  const { ApiKey, baseUrl } = asRecord(entry) as Partial<Model>;
  return {
    ...asRecord(redactBackupCredentials(entry)),
    ...(typeof baseUrl === 'string' && baseUrl && hasNoSecret(baseUrl) ? { baseUrl } : {}),
    ...(isGlobalReference(ApiKey) ? { ApiKey } : {}),
    ...(keyWasSet ? { keyWasSet: true } : {}),
  } as ModelInBackup;
}

/** What an app is in its own workspace, and what a copy for other people leaves out. */
const OWN_FIELDS = [
  'disabled', 'givenName', 'formerNames', 'nameSince', 'installedByItself',
  'rootPath', 'cwd', 'roots', 'hostPathAccess', 'runtimeHomeMode', 'isolation', 'exposeAsMcpServer',
] as const satisfies readonly (keyof MCPStdioConfig)[];

type AppFields = Partial<Omit<MCPStdioConfig, 'transport'> & Omit<MCPStreamableConfig, 'transport'>>;

/** An app in a backup. `signedIn` says that it was signed in, which stays out of the file. */
export type AppInBackup = Partial<MCPServerConfig> & { signedIn?: true };

/** The app asks for each value it had `before` and has no more. */
export function askingForWhatIsGone<App extends object>(before: object, app: App): App {
  const [had, has] = [before as AppFields, app as AppFields].map(({ headers, env }) => ({ ...plainMcpValues(headers), ...plainMcpValues(env) }));
  const gone = Object.keys(has).filter(name => had[name] && !has[name]);
  return gone.length > 0 ? { ...app, requiredValues: [...new Set([...(app as AppFields).requiredValues ?? [], ...gone])] } : app;
}

/** A folder of this workspace, as every workspace can have it. */
function asInAnyWorkspace(folder: string): string {
  const workspace = getWorkspaceDataDir();
  return path.isAbsolute(folder) && isInside(workspace, folder) ? path.relative(workspace, folder).split(path.sep).join('/') : folder;
}

/**
 * An app without its secrets. What it starts with, and its address, come along whole or not at all: with a part of it
 * something else would start. FLUJO knows itself how its own apps start, finds it out again for one it downloads again,
 * and reads it, with what to ask the person, from the file of a bundle.
 */
function appForBackup(entry: unknown): AppInBackup {
  const app = asRecord(entry) as AppFields;
  const isBroughtAgain = app.source?.type === 'github' || app.source?.type === 'mcpb';
  const clean = {
    ...pick(app, OWN_FIELDS), ...appWithoutSecrets(app as MCPServerConfig, new Missing(), isBroughtAgain ? getWorkspaceDataDir() : undefined),
  } as Record<string, unknown> & AppFields;
  for (const whole of [['command', 'args'], ['serverUrl'], ['websocketUrl'], ['launch.command', 'launch.args']]) {
    if (!isEqual(pick(clean, whole), pick(app, whole))) for (const field of whole) delete clean[field.split('.')[0]];
  }
  if (app.launch?.cwd && clean.launch) clean.launch.cwd = app.launch.cwd;
  for (const place of ['rootPath', 'cwd'] as const) if (clean[place]) clean[place] = asInAnyWorkspace(clean[place]);
  if (app.source?.type === 'mcpb') for (const field of ['command', 'args', 'rootPath', 'env']) delete clean[field];
  const builtIn = shippedDescriptorForConfig(app as MCPStdioConfig);
  if (builtIn) {
    for (const field of ['command', 'args', 'cwd', 'rootPath', 'icons']) delete clean[field];
    const own = plainMcpValues(shippedServerEnv(builtIn));
    const given = plainMcpValues(app.env);
    clean.env = Object.fromEntries(Object.entries(clean.env ?? {}).filter(([name]) => !runtimeEnvironmentKeys.has(name) && given[name] !== own[name]));
  }
  return { ...askingForWhatIsGone(app, clean), ...(app.oauthTokens ? { signedIn: true } : {}) } as AppInBackup;
}

export async function ordinaryBackupDataForWrite(selection: string, value: unknown): Promise<unknown> {
  if (selection !== 'models' || !Array.isArray(value)) return ordinaryBackupData(selection, value);
  return Promise.all(value.map(async entry => {
    const model = asRecord(entry) as Partial<Model>;
    const storedKey = typeof model.ApiKey === 'string' ? model.ApiKey : '';
    const keyWasSet = storedKey.trim() !== '' && !isGlobalReference(storedKey) && needsNoKey(model as Model)
      && await decryptApiKey(storedKey) !== ANY_KEY;
    return modelForBackup(entry, keyWasSet);
  }));
}

export function ordinaryBackupData(selection: string, value: unknown): unknown {
  if (selection === 'globalEnvVars') {
    // Unmarked legacy variables can contain credentials: no values are exported.
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(Object.keys(value).map(name => [name, { value: WITHHELD_VARIABLE.value, metadata: { ...WITHHELD_VARIABLE.metadata } }]));
  }
  if (selection === 'mcpServers') return Object.fromEntries(Object.entries(asRecord(value)).map(([name, app]) => [name, appForBackup(app)]));
  if (selection === 'models' && Array.isArray(value)) return value.map(entry => modelForBackup(entry));
  return redactBackupCredentials(value);
}
