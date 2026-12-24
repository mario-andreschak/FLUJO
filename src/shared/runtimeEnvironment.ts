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
    FLUJO_REGISTRY_BASE_URL: 'Use your own FLUJO package registry instead of the public one.',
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
