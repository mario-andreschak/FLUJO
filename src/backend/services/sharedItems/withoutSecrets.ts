import path from 'node:path';
import type {
  EnvVarValue, MCPServerConfig, MCPSSEConfig, MCPStdioConfig, MCPStreamableConfig, MCPWebSocketConfig,
} from '@/shared/types/mcp';
import type { LeftOutReason, LeftOutValue } from '@/shared/types/teamCopy';
import { keyNeededAt } from '@/backend/services/model/storedKey';
import { detectHeuristicSecrets, looksLikeToken } from '@/backend/services/packages/secretHeuristics';
import { isSecretEnvVar } from '@/utils/shared/common';
import { isEncryptedValue, isGlobalReference, isSecretKey } from './secrets';

/**
 * AI models and apps without their secrets, for whoever gets a copy: another
 * workspace, or a backup. What each field becomes stands in the lists of rules,
 * and the compiler refuses a new field until someone decides about it.
 */

export type FieldRule = 'copy' | 'scrub' | 'drop';

type McpFieldName =
  | keyof Required<MCPStdioConfig> | keyof Required<MCPSSEConfig>
  | keyof Required<MCPStreamableConfig> | keyof Required<MCPWebSocketConfig>;

export const MCP_FIELDS = {
  name: 'copy',
  shownName: 'drop',
  baseName: 'drop',
  givenName: 'drop',
  formerNames: 'drop',
  nameSince: 'drop',
  fleet: 'copy',
  transport: 'copy',
  /** Always copied as `true`: nothing starts before the team enters its own values. */
  disabled: 'copy',
  rootPath: 'drop',
  env: 'scrub',
  requiredValues: 'copy',
  _buildCommand: 'scrub',
  _installCommand: 'scrub',
  source: 'scrub',
  installedByItself: 'drop',
  icons: 'copy',
  hostPathAccess: 'drop',
  exposeAsMcpServer: 'drop',
  alwaysOn: 'copy',
  enableMcpApps: 'copy',
  enableMcpSkills: 'copy',
  folder: 'copy',
  favorite: 'copy',
  roots: 'drop',
  sampling: 'copy',
  elicitation: 'copy',
  maxConcurrency: 'copy',
  toolParameterPresets: 'scrub',
  runtimeHomeMode: 'drop',
  isolation: 'drop',
  trustedHost: 'drop',
  command: 'scrub',
  args: 'scrub',
  http: 'copy',
  cwd: 'drop',
  stderr: 'drop',
  maxBufferSize: 'copy',
  redirectPolicy: 'copy',
  serverUrl: 'scrub',
  websocketUrl: 'scrub',
  headers: 'scrub',
  launch: 'scrub',
  authProvider: 'drop',
  eventSourceInit: 'drop',
  requestInit: 'drop',
  fetch: 'drop',
  reconnectionOptions: 'copy',
  sessionId: 'drop',
  oauthClientId: 'copy',
  oauthClientSecret: 'scrub',
  oauthIssuer: 'copy',
  oauthScopes: 'copy',
  oauthClientMetadata: 'copy',
  oauthClientInformation: 'drop',
  oauthTokens: 'drop',
  oauthCodeVerifier: 'drop',
  oauthState: 'drop',
  oauthStateWorkspace: 'drop',
  oauthStateCreatedAt: 'drop',
  oauthStateDiscovery: 'drop',
  authorizationUrl: 'drop',
} as const satisfies Record<McpFieldName, FieldRule>;

const ENTER_VALUE = {
  secret: 'Not copied, because it may be secret. Enter the team\'s own value in the team workspace.',
  address: 'Part of this address looked like a password or key and was not copied. Check the address in the team workspace.',
  folder: 'This points into your own workspace folder, which the team cannot use. Install the app in the team workspace instead.',
  signIn: 'Your own sign-in is not copied. Sign in with the team\'s own account in the team workspace.',
  variable: 'Add this variable in the team workspace, with the team\'s own value.',
} as const satisfies Record<Exclude<LeftOutReason, 'keyElsewhere'>, string>;

/** Collects what was left out, once per field and reason. */
export class Missing {
  readonly list: LeftOutValue[] = [];
  add(field: string, why: keyof typeof ENTER_VALUE = 'secret'): void {
    if (this.list.some(value => value.field === field && value.why === why)) return;
    this.list.push({ field, why, hint: ENTER_VALUE[why] });
  }

  /** The key was saved for another address. */
  addKeyOf(place: string): void {
    this.list.push({ field: 'API key', why: 'keyElsewhere', place, hint: keyNeededAt(place).error });
  }
}

export function pick<T extends object>(item: T, rules: Readonly<Record<string, FieldRule>>,
  scrub: (key: string, value: unknown) => unknown): Partial<T> {
  const out: Partial<T> = {};
  for (const [key, value] of Object.entries(item)) {
    const rule = rules[key];
    // A field nobody classified yet (for example from an older or newer file) is left out.
    if (rule === undefined || rule === 'drop' || value === undefined) continue;
    const next: unknown = rule === 'copy' ? structuredClone(value) : scrub(key, value);
    if (next !== undefined) Object.assign(out, { [key]: next });
  }
  return out;
}

/** `https://<key>@github.com` is a login too. */
const LOGIN_IN_ADDRESS = /\b(?:https?:\/\/[^/?#\s@]+|[a-z][a-z0-9+.-]*:\/\/[^/\s@]*:[^/\s@]+)@/i;
const LOGIN_IN_HEADER = /\bauthorization["']?\s*[:=]\s*["']?(?:(?:basic|bearer|token)\s+)?(?!(?:basic|bearer|token)\b)[^\s"']/i;
const UUID = /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/i;
/** `${global:NAME}` and `${NAME}` name a value. Which version of a program runs is not secret. */
const NOT_SECRET = /\$\{[^}]*\}|\bsha(?:256|512)[:-][\w+/=]+|(?<=\bgit\S*[@#])[0-9a-f]{40}\b/gi;

/** Letters and digits as only chance mixes them. In names people make, a capital begins a word and a number or two stand between them, and no number of theirs has 24 digits. */
function isRandomWord(word: string): boolean {
  if (/\d{24}/.test(word)) return true;
  if (word.length < 16 || !/\d/.test(word) || !/[a-z]/i.test(word)) return false;
  return /^[0-9a-f]+$/i.test(word) || (word.match(/\d(?=[A-Za-z])|[A-Za-z](?=\d)|[a-z](?=[A-Z](?![a-z]))/g) ?? []).length >= 4;
}

/** A key, a password or a login is somewhere in this text, whatever the text is for. */
function looksSecret(given: string): boolean {
  if (isEncryptedValue(given)) return true;
  const text = given.replace(NOT_SECRET, '');
  return LOGIN_IN_ADDRESS.test(text) || LOGIN_IN_HEADER.test(text) || UUID.test(text)
    || detectHeuristicSecrets([{ location: '', text }]).some(({ kind }) => kind === 'token' || kind === 'url-cred')
    || text.split(/[^A-Za-z0-9_-]+/).some(word => looksLikeToken(word))
    || text.split(/[^A-Za-z0-9]+/).some(isRandomWord);
}

/** `--api-key` and `GITHUB_TOKEN` are, `--max-tokens 2000` is not. */
const namesSecret = (name: string, value: string): boolean =>
  isSecretKey(name) || (isSecretEnvVar(name) && !/^(?:\d*|true|false)$/i.test(value));

/** Environment variables and headers: values are secret unless marked `isSecret: false`; `${global:…}` references stay. */
function scrubEnv(record: unknown, label: string, missing: Missing): Record<string, EnvVarValue> | undefined {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return undefined;
  const out: Record<string, EnvVarValue> = {};
  for (const [key, raw] of Object.entries(record as Record<string, unknown>)) {
    const entry = raw && typeof raw === 'object' && !Array.isArray(raw)
      ? raw as { value?: unknown; metadata?: { isSecret?: unknown } } : null;
    const value = entry ? entry.value : raw;
    const text = typeof value === 'string' ? value : '';
    const plain = entry?.metadata?.isSecret === false && !isSecretKey(key) && !looksSecret(text);
    if (plain || isGlobalReference(text)) {
      out[key] = entry ? { value: text, metadata: { isSecret: entry.metadata?.isSecret === true } } : text;
      continue;
    }
    out[key] = { value: '', metadata: { isSecret: true } };
    if (text) missing.add(`${label} ${key}`);
  }
  return out;
}

/** A URL without a user name, password or secret-looking query values. */
export function scrubUrl(value: unknown, label: string, missing: Missing): unknown {
  if (typeof value !== 'string' || !value || isGlobalReference(value)) return value;
  if (isEncryptedValue(value)) {
    missing.add(label);
    return '';
  }
  let url: URL;
  try { url = new URL(value); } catch {
    if (!looksSecret(value)) return value;
    missing.add(label);
    return '';
  }
  let changed = false;
  if (url.username || url.password) {
    url.username = '';
    url.password = '';
    changed = true;
  }
  for (const [key, item] of [...url.searchParams]) {
    if (isSecretKey(key) || /^(?:key|sig|signature|code)$/i.test(key) || looksSecret(item)) {
      url.searchParams.delete(key);
      changed = true;
    }
  }
  for (const part of ['pathname', 'hash'] as const) {
    if (!looksSecret(url[part])) continue;
    url[part] = '';
    changed = true;
  }
  if (!changed) return value;
  missing.add(label, 'address');
  return url.toString();
}

/** Any JSON: secret-looking fields and encrypted values are emptied; `env`/`headers` records are handled as above. */
export function scrubDeep(value: unknown, label: string, missing: Missing, depth = 0): unknown {
  if (depth > 64) return undefined;
  if (isEncryptedValue(value)) {
    missing.add(label);
    return '';
  }
  if (Array.isArray(value)) return value.map(item => scrubDeep(item, label, missing, depth + 1));
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'env' || key === 'headers') {
      out[key] = scrubEnv(item, `${label}: ${key === 'env' ? 'environment variable' : 'header'}`, missing);
    } else if (isSecretKey(key)) {
      if (typeof item === 'string') {
        if (item && !isGlobalReference(item)) missing.add(`${label}: ${key}`);
        out[key] = isGlobalReference(item) ? item : '';
      } else if (item && typeof item === 'object') {
        missing.add(`${label}: ${key}`);
      } else {
        out[key] = item;
      }
    } else {
      out[key] = scrubDeep(item, label, missing, depth + 1);
    }
  }
  return out;
}

function insideFolder(candidate: string, folder: string): boolean {
  if (!path.isAbsolute(candidate)) return false;
  const relative = path.relative(path.resolve(folder), path.resolve(candidate));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** Program arguments: secret ones lose their value; paths inside the private folder are removed. */
function scrubArgs(args: unknown, label: string, privateFolder: string | undefined, missing: Missing): unknown {
  if (!Array.isArray(args)) return args;
  const out: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = typeof args[index] === 'string' ? args[index] as string : String(args[index]);
    const assigned = /^(-{0,2}[^=\s]+)=(.*)$/.exec(arg);
    if (assigned && assigned[2] && !isGlobalReference(assigned[2]) && (namesSecret(assigned[1].replace(/^-+/, ''), assigned[2]) || looksSecret(assigned[2]))) {
      out.push(`${assigned[1]}=`);
      missing.add(`${label} ${assigned[1]}`);
      continue;
    }
    if (looksSecret(arg)) {
      out.push('');
      missing.add(label);
      continue;
    }
    if (privateFolder && insideFolder(arg, privateFolder)) {
      out.push('');
      missing.add(label, 'folder');
      continue;
    }
    out.push(arg);
    const flag = /^-{1,2}([^=\s]+)$/.exec(arg);
    const next = args[index + 1];
    if (flag && typeof next === 'string' && next && !next.startsWith('-') && !isGlobalReference(next) && namesSecret(flag[1], next)) {
      out.push('');
      missing.add(`${label} ${arg}`);
      index++;
    }
  }
  return out;
}

function scrubCommand(command: unknown, privateFolder: string | undefined, missing: Missing, label = 'Program to start'): unknown {
  if (typeof command !== 'string') return command;
  if (looksSecret(command)) {
    missing.add(label);
    return '';
  }
  if (!privateFolder || !insideFolder(command, privateFolder)) return command;
  missing.add(label, 'folder');
  return '';
}

/** An app without its secrets, and without what starts from `privateFolder`. Each secret is noted in `missing`. */
export function appWithoutSecrets(app: MCPServerConfig, missing: Missing, privateFolder?: string): Partial<MCPServerConfig> {
  return pick(app, MCP_FIELDS, (key, value) => {
    switch (key) {
      case 'env': return scrubEnv(value, 'Environment variable', missing);
      case 'headers': return scrubEnv(value, 'Header', missing);
      case 'oauthClientSecret':
        if (isGlobalReference(value)) return value;
        if (typeof value === 'string' && value) missing.add('OAuth client secret');
        return undefined;
      case 'command': return scrubCommand(value, privateFolder, missing);
      case '_installCommand': return scrubCommand(value, undefined, missing, 'Command that installs it');
      case '_buildCommand': return scrubCommand(value, undefined, missing, 'Command that builds it');
      case 'args': return scrubArgs(value, 'Program argument', privateFolder, missing);
      case 'source': {
        const source = value as MCPServerConfig['source'];
        return source?.type === 'github' ? { ...source, repositoryUrl: scrubUrl(source.repositoryUrl, 'Address it was installed from', missing) } : source;
      }
      case 'serverUrl':
      case 'websocketUrl': return scrubUrl(value, 'Server address', missing);
      case 'launch': {
        const launch = value && typeof value === 'object' ? { ...(value as Record<string, unknown>) } : null;
        if (!launch) return undefined;
        delete launch.cwd;
        if (launch.env !== undefined) launch.env = scrubEnv(launch.env, 'Start-up environment variable', missing);
        launch.command = scrubCommand(launch.command, privateFolder, missing);
        if (launch.args !== undefined) launch.args = scrubArgs(launch.args, 'Start-up argument', privateFolder, missing);
        return launch;
      }
      default: return scrubDeep(value, 'Tool preset', missing);
    }
  });
}
