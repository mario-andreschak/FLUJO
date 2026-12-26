import { isPortNumber } from '../../bin/port-number.mjs';

export type RuntimeEnvironmentCategory =
  | 'runtime'
  | 'mcpApps'
  | 'access'
  | 'integration';

export interface RuntimeEnvironmentDefinition<Name extends string = string> {
  name: Name;
  category: RuntimeEnvironmentCategory;
  description: string;
  sensitive?: boolean;
}

function definitions<Name extends string>(
  category: RuntimeEnvironmentCategory,
  entries: Record<Name, string>,
): RuntimeEnvironmentDefinition<Name>[] {
  return (Object.keys(entries) as Name[]).map((name) => ({ name, category, description: entries[name] }));
}

/**
 * Where and how FLUJO runs, set by whoever installs or hosts it and edited in
 * Settings, "How FLUJO is started". Only deployment and security boundaries
 * belong here (#1449); every other variable FLUJO reads is listed with its
 * reason in `src/shared/environmentAllowlist.ts`.
 */
export const RUNTIME_ENVIRONMENT_DEFINITIONS = [
  ...definitions('runtime', {
    FLUJO_PORT: 'Main HTTP port (default 4200).',
    FLUJO_DATA_DIR: 'Installation data root. Changing it also changes where this settings file is read from.',
    FLUJO_BASE_URL: 'Canonical URL used by FLUJO and bundled MCP clients.',
    FLUJO_BROWSER_URL: 'URL opened after startup; falls back to FLUJO_BASE_URL.',
    FLUJO_EXPOSURE_MODE: 'Listener mode: localhost, network, or public.',
    FLUJO_OLLAMA_URL: 'Ollama endpoint (default http://localhost:11434), also asked for when you add a local AI model. Works without a restart.',
    FLUJO_EXTRA_CA_CERTS: 'Path to an additional PEM CA bundle.',
  }),
  ...definitions('mcpApps', {
    FLUJO_MCP_APP_SANDBOX_PORT: 'MCP Apps sandbox listener port (default 4201).',
    FLUJO_MCP_APP_SANDBOX_HOST: 'Explicit MCP Apps sandbox bind address.',
    FLUJO_MCP_APP_SANDBOX_PUBLIC_URL: 'Address for app views behind https; supports an {app} hostname label. Also in Settings under "Who can open FLUJO". Works without a restart.',
    FLUJO_MCP_APP_HOST_ORIGINS: 'Comma-separated exact HTTP(S) origins allowed to embed the sandbox.',
    FLUJO_MCP_APP_ORIGIN_NAMESPACE: 'Deployment namespace for isolating derived MCP App origins.',
  }),
  ...definitions('access', {
    FLUJO_FS_ROOTS: 'Filesystem hard-ceiling paths separated by the platform path delimiter.',
    FLUJO_BASH_ROOTS: 'Bash hard-ceiling paths; falls back to FLUJO_FS_ROOTS.',
  }),
  ...definitions('integration', {
    PLAYWRIGHT_BROWSERS_PATH: 'Playwright browser installation directory.',
    CODEX_HOME: 'Codex home used for model discovery and managed runtime setup.',
    GITHUB_TOKEN: 'GitHub token used to raise package-quality API limits.',
    NODE_OPTIONS: 'Node.js process options; FLUJO may append --use-system-ca.',
    NODE_EXTRA_CA_CERTS: 'Additional Node.js PEM CA bundle.',
    NODE_TLS_REJECT_UNAUTHORIZED: 'Node TLS verification override forwarded to bundled MCP servers.',
    SSL_CERT_FILE: 'TLS CA file forwarded to bundled MCP servers.',
  }),
].map((definition) => ({
  ...definition,
  sensitive: definition.name === 'GITHUB_TOKEN',
}));

export type RuntimeEnvironmentName = typeof RUNTIME_ENVIRONMENT_DEFINITIONS[number]['name'];

export const RUNTIME_ENVIRONMENT_NAMES: ReadonlySet<string> = new Set(
  RUNTIME_ENVIRONMENT_DEFINITIONS.map(({ name }) => name),
);

/** These stand in Settings under a name of their own; the others are for whoever looks after a server. */
type HasOwnPlace = 'FLUJO_DATA_DIR' | 'FLUJO_PORT';
export type ServerValueName = Exclude<RuntimeEnvironmentName, HasOwnPlace>;
const HAS_OWN_PLACE = { FLUJO_DATA_DIR: true, FLUJO_PORT: true } satisfies Record<HasOwnPlace, true>;
export const SERVER_VALUES = RUNTIME_ENVIRONMENT_DEFINITIONS.filter(
  (definition): definition is typeof definition & { name: ServerValueName } => !(definition.name in HAS_OWN_PLACE),
);

/** Addresses read on every use, so a change in the app works without a restart. */
export const LIVE_ADDRESS_NAMES = ['FLUJO_OLLAMA_URL', 'FLUJO_MCP_APP_SANDBOX_PUBLIC_URL'] as const;
export type LiveAddressName = typeof LIVE_ADDRESS_NAMES[number];

export function isLiveAddressName(name: unknown): name is LiveAddressName {
  return LIVE_ADDRESS_NAMES.some((candidate) => candidate === name);
}

/** The process runs with a value that did not come from FLUJO's own settings file. */
export function isSetByAdministrator(
  name: string,
  active: Readonly<Record<string, string | undefined>>,
  configured: Readonly<Record<string, string | undefined>>,
): boolean {
  const value = active[name]?.trim();
  return Boolean(value) && value !== configured[name]?.trim();
}

const FORMS = {
  port: ['FLUJO_PORT', 'FLUJO_MCP_APP_SANDBOX_PORT'],
  address: ['FLUJO_BASE_URL', 'FLUJO_BROWSER_URL', 'FLUJO_OLLAMA_URL', 'FLUJO_MCP_APP_SANDBOX_PUBLIC_URL'],
  addresses: ['FLUJO_MCP_APP_HOST_ORIGINS'],
  folder: ['FLUJO_DATA_DIR', 'PLAYWRIGHT_BROWSERS_PATH', 'CODEX_HOME'],
  folders: ['FLUJO_FS_ROOTS', 'FLUJO_BASH_ROOTS'],
  reach: ['FLUJO_EXPOSURE_MODE'],
  zeroOrOne: ['NODE_TLS_REJECT_UNAUTHORIZED'],
} as const satisfies Record<string, readonly RuntimeEnvironmentName[]>;

type Form = keyof typeof FORMS;
/** The last ones only the computer FLUJO runs on can tell. */
export type ValueProblem = 'invalid' | Exclude<Form, 'port'> | 'taken' | 'notAllowed' | 'file' | 'nodeOptions';

function isHttpAddress(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const { protocol, username, password } = new URL(value);
  return (protocol === 'http:' || protocol === 'https:') && !username && !password;
}

const isWholeFolder = (value: string, isWindows: boolean) => (isWindows ? /^([a-z]:[\\/]|\\\\)/i : /^\//).test(value);
const all = (value: string, between: string, fits: (part: string) => boolean) =>
  value.split(between).map((part) => part.trim()).filter(Boolean).every(fits);

const FITS: Record<Form, (value: string, isWindows: boolean) => boolean> = {
  port: isPortNumber,
  address: (value) => isHttpAddress(value.replace('{app}', 'app')),
  addresses: (value) => all(value, ',', isHttpAddress),
  // Playwright reads 0 as "beside the program".
  folder: (value, isWindows) => value === '0' || isWholeFolder(value, isWindows),
  folders: (value, isWindows) => all(value, isWindows ? ';' : ':', (part) => isWholeFolder(part, isWindows)),
  reach: (value) => ['localhost', 'network', 'public'].includes(value),
  zeroOrOne: (value) => value === '0' || value === '1',
};

/** What is wrong with the form of a value, asked by the field and by the server. An empty one is the usual value. */
export function problemWith(name: string, value: string, isWindows: boolean): ValueProblem | undefined {
  const text = value.trim();
  const form = (Object.keys(FORMS) as Form[]).find((candidate) => (FORMS[candidate] as readonly string[]).includes(name));
  if (!text || !form || (FITS[form](text, isWindows) && !(name === 'FLUJO_DATA_DIR' && text === '0'))) return undefined;
  return form === 'port' ? 'invalid' : form;
}

/** A chosen value FLUJO did not start with, and why. */
export interface LeftOutValue {
  name: string;
  value: string;
  why: 'invalid' | 'taken' | 'notAllowed' | 'gone' | 'noRights' | 'notTaken' | 'notStarted';
  detail?: string;
}

/** How the last start took what was chosen in Settings. */
export interface StartNews {
  port: string;
  folder: string;
  usualFolder: string;
  /** Set where FLUJO is started, so nothing chosen here counts. */
  given: string[];
  leftOut: LeftOutValue[];
  /** Counts from the next start on. */
  waiting: string[];
}
