/**
 * Mapping layer between the official MCP Registry's server.json format
 * (https://registry.modelcontextprotocol.io, schema: server.schema.json)
 * and FLUJO's MCPServerConfig.
 *
 * A registry entry offers zero or more installation options:
 *  - packages: run locally via a package runner (npm→npx, pypi→uvx, oci→docker, nuget→dnx)
 *  - remotes:  connect to a hosted endpoint (streamable-http / sse)
 *
 * This module turns those into Partial<MCPServerConfig> objects that the
 * ServerModal's ConfigureTab can finalize (fill in required env vars, test,
 * save) — the same handoff the GitHub/Remote/Reference tabs use.
 *
 * A package may also run here and answer over HTTP (`streamable-http` / `sse`, #392); it becomes a stdio config
 * with an `http` address.
 */

import { MCPServerConfig, MCPStdioConfig, EnvVarValue, MCPServerIcon, MCPServerSource, MCPProgramHttpEndpoint } from '@/shared/types/mcp/mcp';
import { mergeMcpValues, plainMcpValues } from './values';

// ---------------------------------------------------------------------------
// Registry API shapes (subset of server.schema.json that we consume)
// ---------------------------------------------------------------------------

export interface RegistryKeyValueInput {
  name: string;
  description?: string;
  isRequired?: boolean;
  isSecret?: boolean;
  default?: string;
  value?: string;
  choices?: string[];
  format?: string;
}

export interface RegistryArgument {
  type: 'positional' | 'named';
  name?: string;
  value?: string;
  default?: string;
  valueHint?: string;
  description?: string;
  isRequired?: boolean;
  isRepeated?: boolean;
}

export interface RegistryPackage {
  registryType: string;
  identifier: string;
  version?: string;
  registryBaseUrl?: string;
  runtimeHint?: string;
  transport?: { type?: string; url?: string; headers?: RegistryKeyValueInput[] };
  runtimeArguments?: RegistryArgument[];
  packageArguments?: RegistryArgument[];
  environmentVariables?: RegistryKeyValueInput[];
}

export interface RegistryRemote {
  type: string; // 'streamable-http' | 'sse'
  url: string;
  headers?: RegistryKeyValueInput[];
}

export interface RegistryRepository {
  url?: string;
  source?: string;
  subfolder?: string;
}

export interface RegistryIcon {
  src: string;
  sizes?: string[];
  mimeType?: string;
  /** 'light' | 'dark' — which UI theme the icon is intended for. */
  theme?: string;
}

export interface RegistryServer {
  name: string;
  title?: string;
  description?: string;
  version?: string;
  websiteUrl?: string;
  repository?: RegistryRepository;
  packages?: RegistryPackage[];
  remotes?: RegistryRemote[];
  /** Optional server-provided icons (server.json `icons`); may be absent. */
  icons?: RegistryIcon[];
}

/**
 * Compact quality summary attached to a search/listing result by the ranking
 * layer (GitHub stars + recency, npm downloads, registry status). Present only
 * on results the quality layer actually enriched; absent otherwise.
 */
export interface QualitySummary {
  /** Blended 0..1 composite score the results are sorted by. */
  score: number;
  /** GitHub stars, when the repo was resolved. */
  stars?: number;
  /** npm last-week downloads, when the package was resolved. */
  weeklyDownloads?: number;
  /** Registry lifecycle status ('active' | 'unverified' | …). */
  status?: string;
}

export interface RegistryServerResult {
  server: RegistryServer;
  _meta?: {
    'io.modelcontextprotocol.registry/official'?: {
      status?: string;
      publishedAt?: string;
      updatedAt?: string;
      isLatest?: boolean;
    };
  };
  /** Blended quality signals; set by the ranking layer, absent when not enriched. */
  quality?: QualitySummary;
}

export interface RegistryListResponse {
  servers: RegistryServerResult[];
  metadata?: {
    nextCursor?: string;
    count?: number;
  };
}

// ---------------------------------------------------------------------------
// Install options
// ---------------------------------------------------------------------------

export type InstallOption =
  /** `http` is where the program answers when it speaks HTTP instead of stdio. */
  | { kind: 'package'; label: string; pkg: RegistryPackage; http?: MCPProgramHttpEndpoint }
  | { kind: 'remote'; label: string; remote: RegistryRemote };

const PACKAGE_RUNNERS: Record<string, string> = {
  npm: 'npx',
  pypi: 'uvx',
  oci: 'docker',
  nuget: 'dnx'
};

const REGISTRY_TYPE_LABELS: Record<string, string> = {
  npm: 'npm',
  pypi: 'PyPI',
  oci: 'Docker',
  nuget: 'NuGet',
  mcpb: 'MCPB',
  cargo: 'Cargo'
};

export function registryTypeLabel(registryType: string): string {
  return REGISTRY_TYPE_LABELS[registryType] || registryType;
}

/** A package can only be run with a known program for its registry type, or one the publisher names (`runtimeHint`). */
export function isPackageSupported(pkg: RegistryPackage): boolean {
  if (!pkg.identifier || (!PACKAGE_RUNNERS[pkg.registryType] && !pkg.runtimeHint)) return false;
  return ['stdio', 'streamable-http', 'sse'].includes(pkg.transport?.type || 'stdio');
}

function isRemoteSupported(remote: RegistryRemote): boolean {
  return Boolean(remote.url) && (remote.type === 'streamable-http' || remote.type === 'sse');
}

/**
 * All install options for a registry entry: packages first, then hosted remotes, then packages that answer over HTTP.
 * Entries FLUJO cannot run (unknown package type, unknown transport, no usable address) are left out.
 */
export function getInstallOptions(server: RegistryServer): InstallOption[] {
  const packages: InstallOption[] = [];
  const overHttp: InstallOption[] = [];
  const remotes = (server.remotes ?? []).filter(isRemoteSupported);
  for (const pkg of (server.packages ?? []).filter(isPackageSupported)) {
    const label = `${registryTypeLabel(pkg.registryType)}: ${pkg.identifier}`;
    if (!pkg.transport?.type || pkg.transport.type === 'stdio') {
      packages.push({ kind: 'package', label, pkg });
      continue;
    }
    const program = httpProgramOf(pkg);
    if (program && 'http' in program) overHttp.push({ kind: 'package', label, ...program });
    else if (program && !remotes.some(remote => remote.url === program.url)) remotes.push(program);
  }
  return [...packages, ...remotes.map((remote): InstallOption => ({
    kind: 'remote',
    label: `Remote (${remote.type === 'sse' ? 'SSE' : 'Streamable HTTP'}): ${remote.url}`,
    remote,
  })), ...overHttp];
}

// ---------------------------------------------------------------------------
// Naming helpers
// ---------------------------------------------------------------------------

/**
 * Slugs so generic they identify nothing on their own. Many publishers name
 * their server literally "mcp" (com.googleapis.firestore/mcp, com.notion/mcp,
 * …) — without qualification every one of them would be called "mcp".
 */
const GENERIC_SLUGS = new Set(['mcp', 'server', 'mcp-server', 'mcpserver']);

/**
 * Qualify a generic slug with the most specific namespace segment:
 * "com.googleapis.firestore/mcp" → "firestore-mcp". Returns the slug
 * unchanged when it is distinctive enough by itself.
 */
function qualifiedSlug(registryName: string): string {
  const slashIndex = registryName.indexOf('/');
  const namespace = slashIndex >= 0 ? registryName.slice(0, slashIndex) : '';
  const slug = slashIndex >= 0 ? registryName.slice(slashIndex + 1) : registryName;
  if (!GENERIC_SLUGS.has(slug.toLowerCase()) || !namespace) return slug;
  // Some publishers repeat the generic word in the namespace as well, e.g.
  // "com.paypal.mcp/mcp". Walk backwards to the first distinctive segment so
  // those entries become "paypal-mcp" instead of the meaningless "mcp-mcp".
  const nsSegment = namespace
    .split('.')
    .reverse()
    .find(segment => segment && !GENERIC_SLUGS.has(segment.toLowerCase())) || '';
  return nsSegment ? `${nsSegment}-${slug}` : slug;
}

/** Human-facing display name: title if present, else the part after the namespace. */
export function displayName(server: RegistryServer): string {
  if (server.title) return server.title;
  return qualifiedSlug(server.name);
}

/**
 * Best icon URL for a registry server, or null when none is usable. Prefers an
 * icon matching the given theme, falls back to any icon. Only http(s) sources
 * are returned (a registry entry is untrusted data — never render data: URIs or
 * other schemes as an <img> src). Returns null if the registry provides no
 * icons, in which case the UI falls back to the lettered avatar.
 */
export function serverIconUrl(
  server: RegistryServer,
  theme?: 'light' | 'dark'
): string | null {
  const icons = server.icons;
  if (!icons || icons.length === 0) return null;
  const usable = icons.filter(icon => {
    if (!icon?.src) return false;
    try {
      return /^https?:$/.test(new URL(icon.src).protocol);
    } catch {
      return false;
    }
  });
  if (usable.length === 0) return null;
  const themed = theme ? usable.find(icon => icon.theme === theme) : undefined;
  return (themed ?? usable[0]).src;
}

/**
 * FLUJO server name derived from the registry name: the segment after the
 * namespace (qualified when it is a generic word like "mcp"), restricted to
 * safe characters (it becomes a config key and a directory-name candidate).
 */
export function sanitizeServerName(registryName: string): string {
  const slug = qualifiedSlug(registryName);
  const sanitized = slug.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return sanitized || 'mcp-server';
}

// ---------------------------------------------------------------------------
// Argument / env formatting
// ---------------------------------------------------------------------------

/**
 * Render one server.json argument into command-line tokens.
 *
 * Values may contain `{variable}` templates the registry expects clients to
 * substitute interactively; we keep them verbatim (as with `<placeholders>`)
 * so the user sees and edits them in the arguments field before saving.
 */
function argumentToTokens(arg: RegistryArgument): string[] {
  const value = arg.value ?? arg.default;
  if (arg.type === 'named') {
    if (!arg.name) return [];
    if (value !== undefined && value !== '') return [arg.name, value];
    if (arg.isRequired && arg.valueHint) return [arg.name, `<${arg.valueHint}>`];
    if (arg.isRequired) return [arg.name];
    // Optional named argument with no value: omit rather than emit a bare
    // flag whose meaning we can't know.
    return [];
  }
  // positional
  if (value !== undefined && value !== '') return [value];
  if (arg.isRequired) return [`<${arg.valueHint || 'value'}>`];
  return [];
}

function argumentsToTokens(args?: RegistryArgument[]): string[] {
  return (args ?? []).flatMap(argumentToTokens);
}

/** Loopback: `localhost`, the whole 127.0.0.0/8 block and `::1`. */
function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '::1' || /^127(\.\d{1,3}){3}$/.test(host);
}

const FREE_PORT = '${port}';
const ADDRESS = /^(https?:\/\/)(\[[^\]]+\]|\{[^{}]+\}|[^:/?#{}]+)(?::(\d+|\{[^{}]+\}))?([/?#].*)?$/i;
const PLACEHOLDER = /\{([^{}]+)\}/g;
const placeholderName = (token: string | undefined) => token?.match(/^\{([^{}]+)\}$/)?.[1];

/**
 * How FLUJO runs a package that answers over HTTP: the package on a port of its own (`${port}`, see
 * MCPProgramHttpEndpoint) and its address. Publishers write the address with the names of their own arguments and
 * variables, `http://localhost:{PORT}/mcp` or `http://{--host}:{--port}/mcp`. Some give an address on the internet
 * instead: that is a hosted server, not a program on this computer.
 */
function httpProgramOf(given: RegistryPackage): { pkg: RegistryPackage; http: MCPProgramHttpEndpoint } | RegistryRemote | null {
  const address = given.transport?.url?.match(ADDRESS);
  if (!address) return null;
  const [, protocol, hostToken, portToken, rest = ''] = address;
  const pkg = structuredClone(given);
  const runtimeArguments = pkg.runtimeArguments ??= [];
  const variables = pkg.environmentVariables ??= [];
  const inputs: Array<{ name?: string; value?: string; default?: string }> = [
    ...pkg.packageArguments ?? [], ...runtimeArguments, ...variables,
  ];
  const inputOf = (token: string | undefined) => {
    const name = placeholderName(token);
    return name === undefined ? undefined : inputs.find(input => input.name === name);
  };
  const valueOf = (input: { value?: string; default?: string } | undefined) => input?.value || input?.default;
  const hostInput = inputOf(hostToken);
  const host = placeholderName(hostToken) ? valueOf(hostInput) : hostToken;
  if (!host) return null;
  if (!isLoopbackHost(host) && host !== '0.0.0.0') {
    const url = given.transport!.url!;
    return url.includes('{') ? null : { type: given.transport!.type!, url, headers: given.transport!.headers };
  }

  const fromEnvironment = (name: string, secret: boolean, required: boolean) => {
    const variable = name.replace(/[^a-z0-9]+/gi, '_').replace(/^_+/, '').toUpperCase();
    const declared = variables.find(input => input.name.toUpperCase() === variable);
    if (declared) declared.isRequired ||= required;
    else variables.push({ name: variable, isRequired: required, isSecret: secret });
    return `\${env:${declared?.name ?? variable}}`;
  };
  const fillIn = (text: string, secret: boolean) => text.replace(PLACEHOLDER, (_match, name: string) => {
    const value = name.startsWith('-') ? valueOf(inputOf(`{${name}}`)) : undefined;
    return value ?? fromEnvironment(name, secret, true);
  });

  const declaredPort = placeholderName(portToken) ? valueOf(inputOf(portToken)) : portToken;
  const portInput = inputOf(portToken)
    ?? inputs.find(input => declaredPort && /port/i.test(input.name ?? '') && valueOf(input) === declaredPort);
  const portVariable = variables.find(input => input === portInput)?.name;
  let port = portInput ? FREE_PORT : declaredPort;
  const inContainer = pkg.registryType === 'oci'
    && !runtimeArguments.some(({ name, value }) => /^--net(work)?(=host)?$/.test(name ?? value ?? '') && /host/.test(`${name}${value}`));
  if (inContainer && (portInput || declaredPort)) {
    const isMapping = ({ name }: RegistryArgument) => name === '-p' || name === '--publish';
    const mapped = runtimeArguments.filter(isMapping)
      .map(input => (valueOf(input) ?? '').replace(/\/\w+$/, '').split(':'))
      .find(parts => parts.at(-2) === declaredPort)?.at(-1);
    if (portInput && !declaredPort) portInput.value = FREE_PORT;
    if (hostInput && isLoopbackHost(host)) hostInput.value = '0.0.0.0';
    const inside = mapped ?? (portVariable ? `\${env:${portVariable}}` : declaredPort ?? FREE_PORT);
    pkg.runtimeArguments = [
      ...runtimeArguments.filter(input => !isMapping(input) || !(valueOf(input) ?? '').includes(`${declaredPort}:`)),
      { type: 'named', name: '-p', value: `127.0.0.1:${FREE_PORT}:${inside}` },
    ];
    port = FREE_PORT;
  } else if (portInput) {
    portInput.value = FREE_PORT;
    if (portVariable) port = `\${env:${portVariable}}`;
  } else if (portToken && !port) return null;

  const headers = Object.fromEntries((given.transport?.headers ?? []).filter(header => header.name).map(header => [header.name,
    valueOf(header) ? fillIn(valueOf(header)!, true) : fromEnvironment(`header ${header.name}`, true, Boolean(header.isRequired))]));
  return {
    pkg,
    http: {
      url: `${protocol}${host === '0.0.0.0' ? 'localhost' : host}${port ? `:${port}` : ''}${fillIn(rest, false)}`,
      type: given.transport?.type === 'sse' ? 'sse' : 'streamable',
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
    },
  };
}

function buildEnvRecord(vars?: RegistryKeyValueInput[]): Record<string, EnvVarValue> {
  const env: Record<string, EnvVarValue> = {};
  for (const v of vars ?? []) {
    if (!v.name) continue;
    const value = v.value ?? v.default ?? '';
    env[v.name] = v.isSecret ? { value, metadata: { isSecret: true } } : value;
  }
  return env;
}

// ---------------------------------------------------------------------------
// Config builders
// ---------------------------------------------------------------------------

function baseConfig(server: RegistryServer): Partial<MCPServerConfig> {
  // Registry entries are untrusted. Persist only web-hosted icon sources so a
  // saved config can never later inject a data:, javascript:, or file: URL.
  const icons: MCPServerIcon[] = (server.icons ?? []).flatMap(icon => {
    if (!icon?.src) return [];
    try {
      if (!/^https?:$/.test(new URL(icon.src).protocol)) return [];
    } catch {
      return [];
    }
    const safeIcon: MCPServerIcon = {
      src: icon.src,
      ...(icon.sizes ? { sizes: icon.sizes } : {}),
      ...(icon.mimeType ? { mimeType: icon.mimeType } : {}),
      ...(icon.theme === 'light' || icon.theme === 'dark' ? { theme: icon.theme } : {}),
    };
    return [safeIcon];
  });
  return {
    name: sanitizeServerName(server.name),
    disabled: false,
    env: {},
    _buildCommand: '',
    _installCommand: '',
    ...(icons.length > 0 ? { icons } : {}),
  };
}

function npmSpecifier(pkg: RegistryPackage): string {
  return pkg.version ? `${pkg.identifier}@${pkg.version}` : pkg.identifier;
}

function pypiSpecifier(pkg: RegistryPackage): string {
  return pkg.version ? `${pkg.identifier}==${pkg.version}` : pkg.identifier;
}

function ociImage(pkg: RegistryPackage): string {
  // identifier may already carry a tag or digest (e.g. "mcp/example:1.2.0");
  // only append the version as tag when it doesn't.
  const lastSegment = pkg.identifier.split('/').pop() || pkg.identifier;
  const hasTagOrDigest = lastSegment.includes(':') || lastSegment.includes('@');
  return !hasTagOrDigest && pkg.version ? `${pkg.identifier}:${pkg.version}` : pkg.identifier;
}

/** The program and arguments that run a package. */
function packageCommandAndArgs(pkg: RegistryPackage): {
  command: string;
  args: string[];
  env: Record<string, EnvVarValue>;
} {
  const command = pkg.runtimeHint || PACKAGE_RUNNERS[pkg.registryType];
  const packageTokens = argumentsToTokens(pkg.packageArguments);
  const runtimeTokens = argumentsToTokens(pkg.runtimeArguments);
  const env = buildEnvRecord(pkg.environmentVariables);

  let args: string[];
  switch (pkg.registryType) {
    case 'npm':
      args = [...runtimeTokens, '-y', npmSpecifier(pkg), ...packageTokens];
      break;
    case 'pypi':
      args = [...runtimeTokens, pypiSpecifier(pkg), ...packageTokens];
      break;
    case 'oci': {
      // docker run -i --rm [runtime args] [-e VAR ...] image [package args]
      // Env vars are declared with bare -e flags so the values FLUJO passes to
      // the spawned docker process (from the config's env) reach the container.
      const envFlags = Object.keys(env).flatMap(name => ['-e', name]);
      const base = runtimeTokens[0] === 'run' ? [] : ['run', '-i', '--rm'];
      args = [...base, ...runtimeTokens, ...envFlags, ociImage(pkg), ...packageTokens];
      break;
    }
    case 'nuget':
      args = [...runtimeTokens, npmSpecifier(pkg), '--yes', ...packageTokens];
      break;
    default:
      // Unknown type but publisher provided a runtimeHint: best effort.
      args = [...runtimeTokens, npmSpecifier(pkg), ...packageTokens];
      break;
  }

  return { command, args, env };
}

function buildPackageConfig(
  server: RegistryServer,
  { pkg, http }: Extract<InstallOption, { kind: 'package' }>,
): Partial<MCPServerConfig> {
  const { command, args, env } = packageCommandAndArgs(pkg);
  const base = baseConfig(server);
  return {
    ...base,
    transport: 'stdio',
    command,
    args,
    ...(http ? { http } : {}),
    env,
    // Registry packages have no checkout, but still get a dedicated workspace
    // root. Package runners such as npx/uvx launch from a private runtime cwd (see
    // resolveStdioLaunch), so npm-like tools cannot mistake this for a local package.
    rootPath: `mcp-servers/${base.name}`
  } as Partial<MCPServerConfig>;
}

/** An app whose program the person starts by hand (`launch`), turned into one FLUJO starts; null when that is not possible. */
export function startedByFlujo(config: MCPServerConfig): MCPStdioConfig | null {
  if ((config.transport !== 'streamable' && config.transport !== 'sse') || !config.launch) return null;
  const { launch, serverUrl, headers, transport: type, ...rest } = config;
  if (!URL.canParse(serverUrl) || Object.keys(headers ?? {}).length > 0) return null;
  const { hostname, port } = new URL(serverUrl);
  if (!isLoopbackHost(hostname)) return null;
  const args = [...launch.args ?? []];
  if (port && args[0] === 'run' && !args.some(arg => /^(-p|--publish|--net)/.test(arg))) args.splice(1, 0, '-p', `127.0.0.1:${port}:${port}`);
  return { ...rest, transport: 'stdio', command: launch.command, args, http: { url: serverUrl, type } } as MCPStdioConfig;
}

function buildRemoteConfig(server: RegistryServer, remote: RegistryRemote): Partial<MCPServerConfig> {
  const headers: Record<string, string> = {};
  for (const header of remote.headers ?? []) {
    if (!header.name) continue;
    headers[header.name] = header.value ?? header.default ?? '';
  }

  // Remote servers get a dedicated per-server folder as their root dir, matching the
  // stdio convention (mcp-servers/<name>) — never '/' (issue 52): rootPath feeds the
  // folder pickers, actions on its folder and the git-update route, so a filesystem root
  // would be an overly wide default scope.
  const base = baseConfig(server);
  return {
    ...base,
    transport: remote.type === 'sse' ? 'sse' : 'streamable',
    serverUrl: remote.url,
    headers,
    rootPath: `mcp-servers/${base.name}`
  } as Partial<MCPServerConfig>;
}

/**
 * Build a FLUJO server config from a registry entry + chosen install option.
 * The result is a Partial<MCPServerConfig> meant to pre-fill ConfigureTab;
 * required-but-unknown values are left as visible `<placeholders>` / empty
 * env values for the user to fill in before saving.
 */
export function buildConfigFromOption(
  server: RegistryServer,
  option: InstallOption
): Partial<MCPServerConfig> {
  const config = option.kind === 'package'
    ? buildPackageConfig(server, option)
    : buildRemoteConfig(server, option.remote);
  // Install-origin (#193): every server built from a registry entry carries a
  // `registry` source so package export can serialize it by reference. Both the
  // Marketplace and Spotlight tabs (and the headless installRegistryServer) funnel
  // through here, so setting it once covers all registry-backed install paths.
  const version = option.kind === 'remote'
    ? server.version
    : (option.pkg.version ?? server.version);
  const requiredValues = requiredInputNames(option);
  const source: MCPServerSource = {
    type: 'registry',
    registryName: server.name,
    ...(version ? { version } : {}),
  };
  return { ...config, ...(requiredValues.length > 0 ? { requiredValues } : {}), source } as Partial<MCPServerConfig>;
}

// ---------------------------------------------------------------------------
// Resolved install plan (SEP-1024 consent preview — issue #98)
// ---------------------------------------------------------------------------

/**
 * The exact, untruncated result of resolving a registry entry into something
 * FLUJO would run — WITHOUT running it. This is the SEP-1024 "consent preview":
 * the resolved command + args a caller must be able to show/log/approve before
 * any spawn. It carries env-var NAMES only, never values, per FLUJO's
 * secrets-never-to-the-frontend posture.
 */
export interface ResolvedInstallPlan {
  /** The name the caller asked to install. */
  registryName: string;
  /** The registry server.name actually resolved (may differ from the request). */
  resolvedName: string;
  /** Sanitized FLUJO server name the config would be saved under. */
  serverName: string;
  transport: 'stdio' | 'streamable' | 'sse' | 'websocket';
  /** Runner command for stdio packages, e.g. "npx" / "uvx" / "docker". */
  command?: string;
  /** Untruncated argument vector as it would be spawned. */
  args?: string[];
  /** Where a remote server, or a local program that speaks HTTP, answers. */
  serverUrl?: string;
  /**
   * Multi-command sources (notably GitHub) list every reviewed execution step.
   * Registry packages normally use the top-level command/args only.
   */
  steps?: Array<{ label: string; command: string; args?: string[]; cwd?: string }>;
  /** Required env-var / header NAMES this entry declares — NEVER values. */
  requiredEnvNames: string[];
  /**
   * Registry verification status (from `_meta … status`). 'unverified' when the
   * registry did not assert one — registry entries are self-asserted.
   */
  verificationStatus: string;
}

/** The registry only asserts a lifecycle status; treat only 'active' as vouched-for. */
export function isVerifiedStatus(status: string | undefined | null): boolean {
  return status === 'active';
}

/** Extract the registry verification status, defaulting to 'unverified' when absent. */
export function verificationStatusOf(result: RegistryServerResult | null | undefined): string {
  const status = result?._meta?.['io.modelcontextprotocol.registry/official']?.status;
  return typeof status === 'string' && status.length > 0 ? status : 'unverified';
}

/** Required env-var / header NAMES an option declares (regardless of whether a value exists). */
export function requiredInputNames(option: InstallOption): string[] {
  if (option.kind === 'remote') {
    return (option.remote.headers ?? []).filter(h => h.isRequired && h.name).map(h => h.name);
  }
  return (option.pkg.environmentVariables ?? []).filter(v => v.isRequired && v.name).map(v => v.name);
}

/**
 * Build the resolve-only plan for a registry entry + chosen option. Pure:
 * derives command/args from the same config builders the install/UI use, so the
 * preview is exactly what would be spawned.
 */
export function resolvedPlanFrom(
  registryName: string,
  server: RegistryServer,
  option: InstallOption,
  verificationStatus: string
): ResolvedInstallPlan & { transport: 'stdio' | 'streamable' | 'sse' } {
  // MCPServerConfig is a discriminated union (stdio | websocket | streamable | …);
  // read the transport-specific fields through a loose view rather than narrowing.
  const config = buildConfigFromOption(server, option) as Partial<MCPServerConfig> & {
    command?: string;
    args?: string[];
    serverUrl?: string;
    http?: MCPProgramHttpEndpoint;
  };
  const address = config.serverUrl || config.http?.url;
  const transport = (config.transport ?? 'stdio') as 'stdio' | 'streamable' | 'sse';
  return {
    registryName,
    resolvedName: server.name,
    serverName: (config.name as string) ?? sanitizeServerName(server.name),
    transport,
    ...(config.command ? { command: config.command } : {}),
    ...(Array.isArray(config.args) ? { args: config.args } : {}),
    ...(address ? { serverUrl: address } : {}),
    requiredEnvNames: requiredInputNames(option),
    verificationStatus,
  };
}

// ---------------------------------------------------------------------------
// Spotlight (curated servers)
// ---------------------------------------------------------------------------

/** One curated server, as resolved against the registry. */
export interface SpotlightEntry {
  /** The curated source URL (from the shipped spotlight list) */
  url: string;
  /**
   * Env-var defaults from the shipped spotlight list, merged into the
   * generated config at install time. Always copied from the current shipped
   * config on refresh — never carried forward from a previous cache.
   */
  env?: Record<string, string>;
  /** The resolved registry record; absent when resolution failed */
  result?: RegistryServerResult;
  /** Why resolution failed, when it did */
  error?: string;
}

/** The cached result of resolving the curated list, persisted in storage. */
export interface SpotlightCache {
  /** ISO timestamp of the last (attempted) refresh */
  updatedAt: string;
  entries: SpotlightEntry[];
}

/**
 * Resolve a curated spotlight URL into the registry API path (+query) that
 * yields exactly one server. Three forms are supported:
 *  - exact:    https://registry.modelcontextprotocol.io/v0.1/servers/<name>/versions/<version>
 *  - versions: https://registry.modelcontextprotocol.io/v0.1/servers/<name>/versions
 *              (no version specified — resolved to the latest version via search)
 *  - search:   https://registry.modelcontextprotocol.io/?q=<name>  (first result wins)
 * Returns null for anything else.
 */
export function spotlightRequestPath(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  const query = parsed.searchParams.get('q');
  if (query) {
    return `/v0.1/servers?search=${encodeURIComponent(query)}&version=latest&limit=1`;
  }

  // Exact server-version path: pass through verbatim (name stays URL-encoded)
  if (/^\/v[\d.]+\/servers\/[^/]+\/versions\/[^/]+$/.test(parsed.pathname)) {
    return parsed.pathname;
  }

  // Server path without a version — plain (/servers/<name>) or the registry's
  // versions-list form (/servers/<name>/versions): resolve via search for the
  // latest version. Order matters: the exact-version regex above must run first
  // so /servers/<name>/versions/<version> keeps passing through verbatim.
  const serverMatch = parsed.pathname.match(/^\/v[\d.]+\/servers\/([^/]+)(?:\/versions)?\/?$/);
  if (serverMatch) {
    const name = decodeURIComponent(serverMatch[1]);
    return `/v0.1/servers?search=${encodeURIComponent(name)}&version=latest&limit=1`;
  }

  return null;
}

/**
 * Normalize a registry response body into a single server result. Handles
 * both the list shape ({ servers: [...] }, search form) and the single-server
 * shape ({ server: {...}, _meta }, exact-version form).
 */
export function firstServerFromResponse(body: unknown): RegistryServerResult | null {
  const data = body as { servers?: RegistryServerResult[]; server?: RegistryServer } | null;
  if (data?.servers && data.servers.length > 0) return data.servers[0];
  if (data?.server?.name) return data as RegistryServerResult;
  return null;
}

/**
 * Merge curated spotlight env defaults into a generated server config.
 *
 * Overrides add vars the registry record didn't declare and fill/replace the
 * default value of vars it did declare. When the registry declared a var as
 * secret, the secret shape ({ value, metadata: { isSecret: true } }) is
 * preserved so the value keeps flowing through the encrypted env handling.
 */
export function applySpotlightEnvDefaults(
  config: Partial<MCPServerConfig>,
  overrides?: Record<string, EnvVarValue>
): Partial<MCPServerConfig> {
  if (!overrides || Object.keys(overrides).length === 0) return config;
  const env = mergeMcpValues(config.env, overrides);
  // Same cast the config builders above use: MCPServerConfig types env as an
  // intersection that a plain Record<string, EnvVarValue> can't satisfy.
  return { ...config, env } as Partial<MCPServerConfig>;
}

/**
 * Env vars (or remote headers) the user still has to provide before the
 * server can run — used by the UI to warn before handing off. A curated
 * spotlight env override counts as providing the value.
 */
export function missingRequiredInputs(
  option: InstallOption,
  envOverrides?: Record<string, EnvVarValue>
): string[] {
  const supplied = plainMcpValues(envOverrides);
  if (option.kind === 'remote') {
    return (option.remote.headers ?? [])
      .filter(h => h.isRequired && !(h.value ?? h.default) && !supplied[h.name])
      .map(h => h.name);
  }
  return (option.pkg.environmentVariables ?? [])
    .filter(v => v.isRequired && !(v.value ?? v.default) && !supplied[v.name])
    .map(v => v.name);
}
