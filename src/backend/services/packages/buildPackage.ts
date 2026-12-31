/**
 * Package BUILD/EXPORT service (issue #194).
 *
 * The counterpart to `installPackage.ts`: instead of consuming a manifest, this
 * assembles a `FlujoPackage` (issue #192) FROM the user's existing entities —
 * the backend half of the Packages-page creation wizard. It:
 *
 *   resolve dependencies (subflows, models, MCP servers, planned-exec flows)
 *     -> pack MCP servers by reference (one that exists only here stays, and the page says so)
 *     -> derive secrets (model API keys + secret env/header declarations)
 *     -> serialize via the shared secret-safe serializer (#192)
 *
 * SECURITY: the heavy lifting of never leaking secret material lives in the
 * shared serializer (`serializePackage` strips model `ApiKey`s, refuses any
 * `encrypted:` blob, drops webhook tokens). This module only ever emits
 * *declarations* (names + `isSecret`) for MCP env/headers and secret *refs* for
 * model keys — never a value.
 *
 * The pure helpers (`resolveDependencies`, `packMcpServers`,
 * `deriveModelApiKeyRef`, `buildManifestFromEntities`) take their data as
 * arguments so they are directly unit-testable without any I/O.
 */
import type {
  PackageSelection,
  AutoAddedRef,
  PackageEntityType,
  PackageNote,
  PackageProblem,
  ResolvedSelection,
  PackageMetadataInput,
  BuildManifestResult,
} from '@/shared/types/package/build';
export type { PackageSelection, ResolvedSelection, PackageMetadataInput, BuildManifestResult } from '@/shared/types/package/build';
import uniqBy from 'lodash/uniqBy';
import { createLogger } from '@/utils/logger';
import { ENCRYPTED_PREFIX, GLOBAL_VAR_REGEX, IDENTIFIER_REGEX } from '@/shared/types/package/constants';
import { PUBLIC_IDENTITY_MESSAGE } from '@/shared/types/package/package.schema';
import {
  answersOnlyThere,
  collectAutomationReferences,
  collectFlowReferences,
  serializePackage,
} from '@/shared/types/package/package.serialize';
import { ZodError } from 'zod';
import type {
  FlujoPackage,
  PackageApiKeyRef,
  PackageGlobal,
  PackagedMcpServer,
} from '@/shared/types/package/package';
import type {
  EnvDeclaration,
  HeaderDeclaration,
  McpInstallOrigin,
} from '@/shared/types/package/installOrigin';
import {
  collectSecretPlaceholdersDeep,
  type PackageSecret,
} from '@/shared/types/package/secrets';
import type { SecretSubstitution } from '@/shared/types/package/secretProposal';
import { applySecretSubstitutions, backstopScan, deriveSecretProposals } from './deriveSecrets';
import type { DeriveResult } from './deriveSecrets';
import { extractScanTargets, type ScanTarget } from './secretScanTargets';
import type { SecretProposal } from '@/shared/types/package/secretProposal';
import type { Model } from '@/shared/types/model';
import { modelApiName } from '@/shared/types/model/apiName';
import type { Flow } from '@/shared/types/flow';
import type { EnvVarValue, MCPServerConfig, MCPServerSource } from '@/shared/types/mcp';
import {
  isBoundToAgentWithMemory,
  type PlannedExecution,
} from '@/shared/types/plannedExecution';
import { machineOfAppRelayUrl } from '@/shared/fleetModels';
import { isSecretEnvVar, isSecretHeaderKey } from '@/utils/shared/common';
import { StorageKey } from '@/shared/types/storage';

const log = createLogger('backend/services/packages/buildPackage');

const FLOW_GLOBAL_VAR_REGEX = /\$\{global:([A-Za-z0-9_.-]+)\}/g;

/** Collect `${global:NAME}` references recursively without changing content. */
function collectGlobalsDeep(value: unknown, names = new Set<string>()): Set<string> {
  if (typeof value === 'string') {
    const regex = new RegExp(FLOW_GLOBAL_VAR_REGEX.source, 'g');
    for (const match of value.matchAll(regex)) names.add(match[1]);
    return names;
  }
  if (Array.isArray(value)) {
    for (const child of value) collectGlobalsDeep(child, names);
    return names;
  }
  if (value && typeof value === 'object') {
    for (const child of Object.values(value as Record<string, unknown>)) {
      collectGlobalsDeep(child, names);
    }
  }
  return names;
}

/** Derive install-time global declarations from every selected entity. */
export function previewPackageGlobals(
  resolved: ResolvedSelection,
  entities: PackageEntities,
): PackageGlobal[] {
  const names = new Set<string>();
  const flowIds = new Set(resolved.flowIds);
  const modelIds = new Set(resolved.modelIds);
  const plannedIds = new Set(resolved.plannedExecutionIds);
  for (const flow of entities.flows) {
    if (flowIds.has(flow.id)) collectGlobalsDeep(flow, names);
  }
  for (const model of entities.models) {
    if (modelIds.has(model.id)) collectGlobalsDeep(model, names);
  }
  for (const execution of entities.plannedExecutions) {
    if (plannedIds.has(execution.id)) collectGlobalsDeep(execution, names);
  }
  const packagedMcp = packMcpServers(resolved.mcpServerNames, entities.mcpServers);
  for (const server of packagedMcp) {
    for (const declaration of [...server.envDeclarations, ...(server.headerDeclarations ?? [])]) {
      if (declaration.globalVar) names.add(declaration.globalVar);
      if (declaration.globalTemplate) collectGlobalsDeep(declaration.globalTemplate, names);
    }
    for (const template of server.argTemplates ?? []) {
      collectGlobalsDeep(template.value, names);
    }
  }
  return Array.from(names, (name) => ({
      name,
      description: `Global variable ${name} required by this package`,
      required: true,
      isSecret: entities.globalVariables?.[name]?.isSecret === true,
    }));
}

function normalizeGlobalDeclarations(
  derived: PackageGlobal[],
  supplied: PackageGlobal[],
): PackageGlobal[] {
  const suppliedByName = new Map(supplied.map((entry) => [entry.name, entry]));
  return derived.map((entry) => {
    const override = suppliedByName.get(entry.name);
    return override
      ? {
          ...entry,
          description: override.description?.trim() || entry.description,
          required: override.required !== false,
          isSecret: override.isSecret === true,
        }
      : entry;
  });
}

/** Names of entity secrets that the author chose not to request on install. */
export type ExcludedPackageSecrets = string[];

/** Convert a model key to no-key when its derived declaration was excluded. */
function excludeModelSecret(
  derived: ReturnType<typeof deriveModelApiKeyRef>,
  excluded: Set<string>,
): ReturnType<typeof deriveModelApiKeyRef> {
  if (derived.secret && excluded.has(derived.secret.name)) {
    return { ref: { kind: 'none' } };
  }
  return derived;
}

/** Remove MCP secret bindings selected for exclusion while retaining metadata. */
function excludeMcpSecrets(servers: PackagedMcpServer[], excluded: Set<string>): void {
  for (const server of servers) {
    for (const declaration of [...server.envDeclarations, ...(server.headerDeclarations ?? [])]) {
      if (declaration.secretRef && excluded.has(declaration.secretRef)) {
        delete declaration.secretRef;
      }
    }
  }
}

/** The live entities the resolver/serializer draws from. */
export interface PackageEntities {
  flows: Flow[];
  models: Model[];
  mcpServers: MCPServerConfig[];
  plannedExecutions: PlannedExecution[];
  /** Secret metadata only; global values are never included in package entities. */
  globalVariables?: Record<string, { isSecret: boolean }>;
}

// ---------------------------------------------------------------------------
// Dependency resolution (pure)
// ---------------------------------------------------------------------------

/**
 * What the chosen parts need, all the way down: helpers, AI models with those that answer in their place, apps, and
 * whatever starts or checks an automation. What was deleted is noted and left out, so there is always a package.
 */
export function resolveDependencies(
  selection: PackageSelection,
  entities: PackageEntities,
): ResolvedSelection {
  const flowById = new Map(entities.flows.map((f) => [f.id, f]));
  const modelById = new Map(entities.models.map((m) => [m.id, m]));
  const serverByName = new Map(entities.mcpServers.map((s) => [s.name, s]));
  const peById = new Map(entities.plannedExecutions.map((p) => [p.id, p]));
  const parts = { flow: flowById, model: modelById, mcpServer: serverByName };

  const found = { flow: new Set<string>(), model: new Set<string>(), mcpServer: new Set<string>() };
  const chosen = {
    flow: new Set(selection.flowIds), model: new Set(selection.modelIds), mcpServer: new Set(selection.mcpServerNames),
  };
  const plannedExecutionIds: string[] = [];
  const autoAdded: AutoAddedRef[] = [];
  const notes: PackageNote[] = [];

  const queue: Array<{ type: keyof typeof parts; id: string; by?: { name: string; reason: string } }> = [];
  const need = (type: keyof typeof parts, ids: readonly string[] | undefined, by?: { name: string; reason: string }) =>
    queue.push(...(ids ?? []).map((id) => ({ type, id, by })));
  const needAll = (references: ReturnType<typeof collectFlowReferences>, by: { name: string; reason: string }, helper = by) => {
    need('flow', references.flowIds, helper);
    need('model', references.modelIds, by);
    need('mcpServer', references.mcpServerNames, by);
  };

  for (const id of new Set(selection.plannedExecutionIds)) {
    const automation = peById.get(id);
    if (!automation) continue;
    const { flowId, modelId } = automation;
    if (modelId ? !modelById.has(modelId) : !flowById.has(flowId)) {
      notes.push({ kind: 'gone', type: modelId ? 'model' : 'flow', usedBy: automation.name });
      continue;
    }
    plannedExecutionIds.push(id);
    needAll(collectAutomationReferences(automation), { name: automation.name, reason: `used by planned execution "${automation.name}"` });
  }
  need('flow', selection.flowIds);
  need('model', selection.modelIds);
  need('mcpServer', selection.mcpServerNames);

  for (const { type, id, by } of queue) {
    if (found[type].has(id)) continue;
    const part = parts[type].get(id);
    if (!part) {
      if (by && !notes.some((note) => note.kind === 'gone' && note.type === type && note.usedBy === by.name)) notes.push({ kind: 'gone', type, usedBy: by.name });
      continue;
    }
    const why = type === 'mcpServer' ? whyAppStays(part as MCPServerConfig) : undefined;
    if (why) {
      if (!notes.some((note) => note.kind === 'app-stays' && note.name === id)) notes.push({ kind: 'app-stays', name: id, why });
      continue;
    }
    found[type].add(id);
    if (by && !chosen[type].has(id)) autoAdded.push({ type, id, reason: by.reason });
    if (type === 'flow') {
      const { name } = part as Flow;
      needAll(collectFlowReferences(part as Flow), { name, reason: `used by flow "${name}"` }, { name, reason: `subflow of "${name}"` });
    }
    if (type === 'model') {
      const model = part as Model;
      const name = model.displayName || model.name;
      need('model', [...(model.standInId ? [model.standInId] : []), ...(model.fallbackPolicy?.modelIds ?? [])], { name, reason: `stands in for "${name}"` });
      if (answersOnlyThere(model)) notes.push({ kind: 'ai-stays', name });
    }
  }

  return {
    flowIds: [...found.flow],
    modelIds: [...found.model],
    mcpServerNames: [...found.mcpServer],
    plannedExecutionIds,
    autoAdded,
    notes,
  };
}

// ---------------------------------------------------------------------------
// MCP validation + by-reference packaging (pure)
// ---------------------------------------------------------------------------

/** Map a live MCP `source` (#193) to a package `installOrigin` (#192), or null for local/unknown. */
export function mapInstallOrigin(config: MCPServerConfig): McpInstallOrigin | null {
  const source: MCPServerSource | undefined = config.source;
  if (!source || source.type === 'local') return null;
  switch (source.type) {
    case 'github': {
      const installCommand = config._installCommand?.trim();
      const buildCommand = config._buildCommand?.trim();
      return {
        sourceType: 'github',
        ref: source.repositoryUrl,
        ...(source.ref ? { gitRef: source.ref } : {}),
        ...(source.subdirectory ? { subdirectory: source.subdirectory } : {}),
        ...(installCommand ? { installCommand } : {}),
        ...(buildCommand ? { buildCommand } : {}),
        name: config.name,
      };
    }
    case 'registry':
      return { sourceType: 'registry', ref: source.registryName, name: config.name };
    case 'marketplace':
      return { sourceType: 'marketplace', ref: source.id, name: config.name };
    case 'remote': {
      const url =
        (config as { serverUrl?: string }).serverUrl ??
        (config as { websocketUrl?: string }).websocketUrl;
      return { sourceType: 'remote', url, name: config.name };
    }
    default:
      return null;
  }
}

function isSecretValue(value: EnvVarValue | undefined): boolean {
  return typeof value === 'object' && value !== null && value.metadata?.isSecret === true;
}

/** The literal string carried by either the legacy string or metadata object shape. */
function literalValue(value: EnvVarValue | undefined): string | undefined {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && typeof value.value === 'string') {
    return value.value;
  }
  return undefined;
}

/**
 * Build env/header DECLARATIONS (names + isSecret, never a literal secret
 * value). A literal `${global:VAR}` value IS preserved as a `globalVar`
 * binding (not a value) — otherwise it is silently dropped on install, same
 * class of bug as an unrecorded model API key global-var binding. Legacy
 * plain-string entries have no metadata, so infer their secret status from the
 * key exactly as the MCP editors/masking layer do. Explicit object metadata
 * remains authoritative, including an intentional `isSecret: false`.
 */
function declarationsFrom(
  record: Record<string, EnvVarValue> | undefined,
  inferLegacySecret: (name: string) => boolean,
): EnvDeclaration[] {
  if (!record) return [];
  return Object.entries(record).map(([name, value]) => {
    const hasExplicitMetadata =
      typeof value === 'object' &&
      value !== null &&
      typeof value.metadata?.isSecret === 'boolean';
    const literal = literalValue(value) ?? '';
    const globalMatch = GLOBAL_VAR_REGEX.exec(literal);
    const embeddedGlobalNames = collectGlobalsDeep(literal);
    return {
      name,
      isSecret: hasExplicitMetadata ? isSecretValue(value) : inferLegacySecret(name),
      ...(globalMatch ? { globalVar: globalMatch[1] } : {}),
      ...(!globalMatch && embeddedGlobalNames.size > 0 ? { globalTemplate: literal } : {}),
    };
  });
}

/** Why an app cannot come along, or undefined when it can. */
function whyAppStays(config: MCPServerConfig): Extract<PackageNote, { kind: 'app-stays' }>['why'] | undefined {
  if (machineOfAppRelayUrl((config as { serverUrl?: string }).serverUrl)) return 'other-machine';
  if ((config as { launch?: unknown }).launch) return 'by-hand';
  return mapInstallOrigin(config) ? undefined : 'only-here';
}

/**
 * Pack the selected MCP servers by reference: where each comes from, and the names of what it needs. One that exists
 * only here cannot be found by anybody else, so it stays; the agents go on naming it.
 */
export function packMcpServers(
  serverNames: string[],
  servers: MCPServerConfig[],
): PackagedMcpServer[] {
  const byName = new Map(servers.map((s) => [s.name, s]));
  return serverNames.flatMap((name) => {
    const config = byName.get(name);
    const installOrigin = config && !whyAppStays(config) && mapInstallOrigin(config);
    if (!config || !installOrigin) return [];
    const headers = (config as { headers?: Record<string, EnvVarValue> }).headers;
    const headerDeclarations: HeaderDeclaration[] = declarationsFrom(headers, isSecretHeaderKey);
    const argTemplates =
      config.transport === 'stdio' && Array.isArray(config.args)
        ? config.args.flatMap((value, index) =>
            typeof value === 'string' && collectGlobalsDeep(value).size > 0
              ? [{ index, value }]
              : [],
          )
        : [];
    return [{
      name: config.name,
      transport: config.transport,
      ...(config.disabled ? { disabled: true } : {}),
      ...(config.folder ? { folder: config.folder } : {}),
      installOrigin,
      envDeclarations: declarationsFrom(config.env, isSecretEnvVar),
      ...(headerDeclarations.length ? { headerDeclarations } : {}),
      ...(argTemplates.length ? { argTemplates } : {}),
    }];
  });
}

// ---------------------------------------------------------------------------
// Secret derivation (pure)
// ---------------------------------------------------------------------------

/** Turn any string into a valid secret / identifier name (#192 IDENTIFIER_REGEX). */
export function toSecretName(prefix: string, raw: string): string {
  const cleaned = `${prefix}_${raw}`
    .toUpperCase()
    .replace(/[^A-Z0-9_.-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const name = cleaned || `${prefix}_SECRET`;
  return IDENTIFIER_REGEX.test(name) ? name : `${prefix}_SECRET`;
}

/**
 * Decide how a packaged model's API key is supplied WITHOUT ever reading the
 * value: empty key -> none; a `${global:VAR}` binding -> global; anything else
 * (a real or masked key) -> a declared secret. The serializer strips the real
 * `ApiKey` regardless.
 */
export function deriveModelApiKeyRef(model: Model): { ref: PackageApiKeyRef; secret?: PackageSecret } {
  const key = (model.ApiKey ?? '').trim();
  if (!key || answersOnlyThere(model)) return { ref: { kind: 'none' } };

  const globalMatch = GLOBAL_VAR_REGEX.exec(key);
  if (globalMatch) return { ref: { kind: 'global', var: globalMatch[1] } };

  const secretName = toSecretName('MODEL', model.displayName || model.name || model.id);
  return {
    ref: { kind: 'secret', secret: secretName },
    secret: {
      name: secretName,
      description: `API key for model "${model.displayName || model.name}"`,
      required: true,
    },
  };
}

/**
 * Derive `secrets[]` for the packaged MCP servers' secret env/header
 * declarations, binding each secret declaration to a `secretRef`. Mutates the
 * declarations in place (adds `secretRef`) and returns the new secret entries.
 */
export function deriveMcpSecrets(servers: PackagedMcpServer[]): PackageSecret[] {
  const secrets: PackageSecret[] = [];
  const seen = new Set<string>();
  const addFor = (serverName: string, decls: EnvDeclaration[] | undefined) => {
    for (const decl of decls ?? []) {
      // A global binding already supplies the value on the installing host. It
      // may still be marked secret (PAT/API-key globals should be), but must not
      // also create an install-time secret prompt.
      if (!decl.isSecret || decl.secretRef || decl.globalVar || decl.globalTemplate) continue;
      const secretName = toSecretName('MCP', `${serverName}_${decl.name}`);
      decl.secretRef = secretName;
      if (!seen.has(secretName)) {
        seen.add(secretName);
        secrets.push({
          name: secretName,
          description: `Secret "${decl.name}" for MCP server "${serverName}"`,
          required: true,
        });
      }
    }
  };
  for (const server of servers) {
    addFor(server.name, server.envDeclarations);
    addFor(server.name, server.headerDeclarations);
  }
  return secrets;
}

/**
 * Rebuild declarations for placeholders already embedded in packageable
 * content. This is required when re-exporting entities installed from another
 * package: install resolves provided values, but unresolved optional values can
 * legitimately remain as `{{secret.NAME}}` references in the saved entity.
 */
function deriveEmbeddedContentSecrets(
  flows: Flow[],
  models: Model[],
  plannedExecutions: PlannedExecution[],
): PackageSecret[] {
  const modelsWithoutApiKeys = models.map(({ ApiKey: _dropped, ...model }) => model);
  const executionsWithoutWebhookTokens = plannedExecutions.map((execution) => {
    if (execution.trigger?.type === 'mcp-event') {
      const { secret: _droppedSecret, ...eventTrigger } = execution.trigger;
      return { ...execution, trigger: eventTrigger };
    }
    if (execution.trigger?.type !== 'webhook') return execution;
    const { token: _dropped, ...trigger } = execution.trigger;
    return { ...execution, trigger };
  });
  const names = collectSecretPlaceholdersDeep({
    flows,
    models: modelsWithoutApiKeys,
    plannedExecutions: executionsWithoutWebhookTokens,
  });
  return names.map((name) => ({
    name,
    description: `Secret "${name}" referenced by packaged content`,
    required: true,
  }));
}

/**
 * Preview the secrets a resolved selection will declare (embedded content
 * placeholders + model API keys + MCP secret env/header declarations), WITHOUT
 * building the whole manifest. Powers the wizard's "Secret review" step. Pure.
 */
export function previewPackageSecrets(
  resolved: ResolvedSelection,
  entities: PackageEntities,
): PackageSecret[] {
  const flowById = new Map(entities.flows.map((flow) => [flow.id, flow]));
  const modelById = new Map(entities.models.map((m) => [m.id, m]));
  const plannedById = new Map(entities.plannedExecutions.map((execution) => [execution.id, execution]));
  const secrets: PackageSecret[] = [];
  const seen = new Set<string>();
  const push = (s?: PackageSecret) => {
    if (s && !seen.has(s.name)) {
      seen.add(s.name);
      secrets.push(s);
    }
  };

  for (const id of resolved.modelIds) {
    const model = modelById.get(id);
    if (model) push(deriveModelApiKeyRef(model).secret);
  }
  const mcp = packMcpServers(resolved.mcpServerNames, entities.mcpServers);
  for (const s of deriveMcpSecrets(mcp)) push(s);
  const selectedFlows = resolved.flowIds
    .map((id) => flowById.get(id))
    .filter((flow): flow is Flow => Boolean(flow));
  const selectedModels = resolved.modelIds
    .map((id) => modelById.get(id))
    .filter((model): model is Model => Boolean(model));
  const selectedExecutions = resolved.plannedExecutionIds
    .map((id) => plannedById.get(id))
    .filter((execution): execution is PlannedExecution => Boolean(execution));
  for (const s of deriveEmbeddedContentSecrets(selectedFlows, selectedModels, selectedExecutions)) push(s);
  return secrets;
}

// ---------------------------------------------------------------------------
// Manifest assembly (pure, given resolved entities)
// ---------------------------------------------------------------------------

/** The parts and settings that do not fit into a package, each once. */
function problemsOf(
  { issues }: ZodError,
  { flows, models, plannedExecutions, servers }: { flows: Flow[]; models: Model[]; plannedExecutions: PlannedExecution[]; servers: PackagedMcpServer[] },
): PackageProblem[] {
  const parts: Record<string, { type: PackageEntityType; names: string[] }> = {
    flows: { type: 'flow', names: flows.map(({ name }) => name) },
    models: { type: 'model', names: models.map(({ displayName, name }) => displayName || name) },
    mcpServers: { type: 'mcpServer', names: servers.map(({ name }) => name) },
    plannedExecutions: { type: 'plannedExecution', names: plannedExecutions.map(({ name }) => name) },
  };
  const problems = issues.map(({ path: [list, index, ...setting], message }): PackageProblem => {
    const of = parts[String(list)];
    const kind = message === PUBLIC_IDENTITY_MESSAGE ? 'private-name' : message.includes(ENCRYPTED_PREFIX) ? 'key-inside' : 'setting';
    return {
      kind,
      ...(of && typeof index === 'number' ? { part: { type: of.type, name: of.names[index] } } : {}),
      ...(kind === 'setting' ? { setting: (of ? setting : [list, index, ...setting]).filter((step) => step !== undefined).join(' ') } : {}),
    };
  });
  return uniqBy(problems, (problem) => JSON.stringify(problem));
}

/**
 * Assemble + serialize a package from an ALREADY-RESOLVED selection and the
 * live entities. Pure (no I/O) so it is directly unit-testable. A setting that
 * cannot be in a package comes back as a problem that names its part.
 */
export function buildManifestFromEntities(
  resolved: ResolvedSelection,
  entities: PackageEntities,
  metadata: PackageMetadataInput,
  /**
   * User-accepted content-secret substitutions (issue #195). Each occurrence of
   * `excerpt` is replaced by a `{{secret.NAME}}` placeholder in the packaged
   * entities and declared in `secrets[]`; the result is re-scanned as a
   * backstop. Empty by default so the base #194 build path is unchanged.
   */
  substitutions: SecretSubstitution[] = [],
  globalDeclarations: PackageGlobal[] = [],
  excludedSecrets: ExcludedPackageSecrets = [],
): BuildManifestResult {
  const notes = [...resolved.notes];

  const flowById = new Map(entities.flows.map((f) => [f.id, f]));
  const modelById = new Map(entities.models.map((m) => [m.id, m]));
  const peById = new Map(entities.plannedExecutions.map((p) => [p.id, p]));

  const mcp = packMcpServers(resolved.mcpServerNames, entities.mcpServers);
  const excludedSecretNames = new Set(excludedSecrets);

  // Secrets: model keys + MCP secret declarations.
  const secrets: PackageSecret[] = [];
  const secretNames = new Set<string>();
  const pushSecret = (s?: PackageSecret) => {
    if (s && !secretNames.has(s.name)) {
      secretNames.add(s.name);
      secrets.push(s);
    }
  };

  const modelsRaw = resolved.modelIds
    .map((id) => modelById.get(id))
    .filter((m): m is Model => Boolean(m));
  const flowsRaw = resolved.flowIds
    .map((id) => flowById.get(id))
    .filter((f): f is Flow => Boolean(f));
  const plannedExecutionsRaw = resolved.plannedExecutionIds
    .map((id) => peById.get(id))
    .filter((p): p is PlannedExecution => Boolean(p));

  // Apply user-accepted content-secret substitutions (issue #195), if any. This
  // deep-clones the entities (inputs untouched) and adds one required
  // `secrets[]` entry per distinct placeholder.
  let models = modelsRaw;
  let flows = flowsRaw;
  let plannedExecutions = plannedExecutionsRaw;
  if (substitutions.length > 0) {
    const sub = applySecretSubstitutions(
      { flows, models: modelsRaw, plannedExecutions: plannedExecutionsRaw },
      substitutions,
    );
    models = sub.entities.models;
    flows = sub.entities.flows;
    plannedExecutions = sub.entities.plannedExecutions;
    for (const s of sub.secrets) pushSecret(s);
  }

  const modelInputs = models.map((model) => {
    const { ref, secret } = excludeModelSecret(deriveModelApiKeyRef(model), excludedSecretNames);
    pushSecret(secret);
    return { model, apiKeyRef: ref };
  });

  for (const s of deriveMcpSecrets(mcp)) pushSecret(s);
  excludeMcpSecrets(mcp, excludedSecretNames);
  const embeddedSecrets = deriveEmbeddedContentSecrets(flows, models, plannedExecutions);
  const embeddedSecretNames = new Set(embeddedSecrets.map((secret) => secret.name));
  for (let i = secrets.length - 1; i >= 0; i -= 1) {
    if (excludedSecretNames.has(secrets[i].name) && !embeddedSecretNames.has(secrets[i].name)) {
      secretNames.delete(secrets[i].name);
      secrets.splice(i, 1);
    }
  }
  for (const secret of embeddedSecrets) pushSecret(secret);

  // requiredGlobals: every `${global:VAR}` this package expects the INSTALLING
  // host to already have set — model API keys bound to a global var, plus any
  // MCP env/header value literally bound to one. Declared so install can warn
  // the user instead of silently shipping a dead `${global:VAR}` reference.
  const requiredGlobals = new Set<string>();
  for (const { apiKeyRef } of modelInputs) {
    if (apiKeyRef.kind === 'global') requiredGlobals.add(apiKeyRef.var);
  }
  for (const server of mcp) {
    for (const decl of [...server.envDeclarations, ...(server.headerDeclarations ?? [])]) {
      if (decl.globalVar) requiredGlobals.add(decl.globalVar);
      if (decl.globalTemplate) {
        collectGlobalsDeep(decl.globalTemplate, requiredGlobals);
      }
    }
    for (const template of server.argTemplates ?? []) {
      collectGlobalsDeep(template.value, requiredGlobals);
    }
  }
  const globals = normalizeGlobalDeclarations(
    previewPackageGlobals(resolved, entities),
    globalDeclarations,
  );
  // Keep the legacy compatibility field complete. New installers should use
  // globals[].required, but older installers only inspect requiredGlobals.
  for (const global of globals) {
    if (global.required) requiredGlobals.add(global.name);
  }

  try {
    const { json, package: pkg } = serializePackage({
      id: metadata.id,
      name: metadata.name,
      version: metadata.version,
      description: metadata.description,
      author: metadata.author,
      publisher: metadata.publisher,
      tags: metadata.tags,
      ...(requiredGlobals.size > 0 ? { requiredGlobals: Array.from(requiredGlobals) } : {}),
      ...(globals.length > 0 ? { globals } : {}),
      secrets,
      models: modelInputs,
      mcpServers: mcp,
      flows,
      plannedExecutions,
    });
    // Heuristic backstop (issue #195): name any likely secret still present
    // after substitution. It never blocks the export.
    if (substitutions.length > 0) {
      const left = new Set(backstopScan({ flows, models, plannedExecutions }));
      notes.push(...Array.from(left, (text) => ({ kind: 'private-left' as const, text })));
    }
    return { ok: true, json, package: pkg, resolved, problems: [], notes };
  } catch (err) {
    if (!(err instanceof ZodError)) throw err;
    return { ok: false, resolved, problems: problemsOf(err, { flows, models, plannedExecutions, servers: mcp }), notes };
  }
}

// ---------------------------------------------------------------------------
// I/O orchestration
// ---------------------------------------------------------------------------

/** Load every packageable entity from the backend services. */
export async function loadPackageableEntities(): Promise<PackageEntities> {
  const { flowService } = await import('@/backend/services/flow');
  const { modelService } = await import('@/backend/services/model');
  const { loadServerConfigs } = await import('@/backend/services/mcp/config');
  const { getSchedulerService } = await import('@/backend/services/scheduler');
  const { loadItem } = await import('@/utils/storage/backend');

  const [flows, models, serverConfigsRaw, peList, storedGlobals] = await Promise.all([
    flowService.loadFlows(),
    modelService.loadModels(),
    loadServerConfigs(),
    getSchedulerService().list(),
    loadItem<Record<string, unknown>>(StorageKey.GLOBAL_ENV_VARS, {}),
  ]);

  const mcpServers = Array.isArray(serverConfigsRaw) ? serverConfigsRaw : [];
  const plannedExecutions = peList.map((entry) => entry.execution);
  const globalVariables = Object.fromEntries(
    Object.entries(storedGlobals).map(([name, raw]) => {
      const value = raw as { value?: unknown; metadata?: { isSecret?: unknown } } | string;
      const isSecret =
        (typeof value === 'object' && value !== null && value.metadata?.isSecret === true) ||
        (typeof value === 'string' &&
          (value.startsWith('encrypted:') || value.startsWith('encrypted_failed:')));
      return [name, { isSecret }];
    }),
  );

  return { flows, models, mcpServers, plannedExecutions, globalVariables };
}

/** Resolve a selection against the live entities (I/O wrapper). */
export async function resolvePackageSelection(selection: PackageSelection): Promise<{
  resolved: ResolvedSelection;
  entities: PackageEntities;
}> {
  const entities = await loadPackageableEntities();
  const requestedExecutionIds = new Set(selection.plannedExecutionIds ?? []);
  if (entities.plannedExecutions.some((execution) => (
    requestedExecutionIds.has(execution.id)
    && isBoundToAgentWithMemory(execution)
  ))) {
    // Package workflows are portable legacy-Flow workflows. Refuse at the
    // shared selection choke point so resolve, secret scanning/model passes,
    // manifest building and publishing helpers cannot inspect or serialize a
    // workspace-local Persona target.
    throw new Error('Persona-targeted planned executions cannot be packaged.');
  }
  const resolved = resolveDependencies(selection, entities);
  return { resolved, entities };
}

/** Full build: load entities, resolve, validate, serialize (I/O wrapper). */
export async function buildPackageManifest(
  selection: PackageSelection,
  metadata: PackageMetadataInput,
  /** Accepted content-secret proposals from the "Secret review" step (#195). */
  acceptedSecrets: SecretProposal[] = [],
  globalDeclarations: PackageGlobal[] = [],
  excludedSecrets: ExcludedPackageSecrets = [],
): Promise<BuildManifestResult> {
  log.info(`Building package "${metadata.name}" v${metadata.version}`);
  const { resolved, entities } = await resolvePackageSelection(selection);
  const substitutions = acceptedSecrets
    .filter((p) => p.excerpt && p.suggestedSecretName)
    .map((p) => ({
      excerpt: p.excerpt,
      secretName: p.suggestedSecretName.replace(/[^A-Za-z0-9_.-]+/g, '_'),
      description: p.suggestedDescription,
    }));
  return buildManifestFromEntities(
    resolved,
    entities,
    metadata,
    substitutions,
    globalDeclarations,
    excludedSecrets,
  );
}

/**
 * Restrict live entities to a resolved selection's subset — the content that
 * will actually be packaged — so the secret scan only sees what ships.
 */
function restrictToResolved(resolved: ResolvedSelection, entities: PackageEntities) {
  const flowIds = new Set(resolved.flowIds);
  const modelIds = new Set(resolved.modelIds);
  const peIds = new Set(resolved.plannedExecutionIds);
  return {
    flows: entities.flows.filter((f) => flowIds.has(f.id)),
    models: entities.models.filter((m) => modelIds.has(m.id)),
    plannedExecutions: entities.plannedExecutions.filter((p) => peIds.has(p.id)),
  };
}

/**
 * Derive content-secret PROPOSALS for a selection (issue #195): resolve the
 * selection, restrict to what ships, run the heuristic pass, and — only when a
 * model is chosen — the optional model-driven pass (via
 * `modelService.generateChatCompletion`). Pure detection: no substitution, no
 * manifest. I/O wrapper.
 */
export async function deriveSecretsForSelection(
  selection: PackageSelection,
  options: {
    modelIdentifier?: string;
    entropyThreshold?: number;
    enableEntropy?: boolean;
    enableRepoSlug?: boolean;
  } = {},
): Promise<DeriveResult> {
  const { resolved, entities } = await resolvePackageSelection(selection);
  const scanEntities = restrictToResolved(resolved, entities);

  const deriveOptions: import('./deriveSecrets').DeriveOptions = {
    entropyThreshold: options.entropyThreshold,
    enableEntropy: options.enableEntropy,
    enableRepoSlug: options.enableRepoSlug,
  };
  if (options.modelIdentifier) {
    const { modelService } = await import('@/backend/services/model');
    const byId = await modelService.getModel(options.modelIdentifier);
    if (byId?.ownerCredentialBinding !== undefined) {
      const base = await deriveSecretProposals(scanEntities, deriveOptions);
      return {
        proposals: base.proposals,
        warnings: [...base.warnings, 'Model-driven pass returned an error: Owner-bound models require an authorized model-step transport.'],
      };
    }
    const resolvedIdentifier = byId
      ? (byId.fallbackPolicy ? byId.name : modelApiName(byId))
      : options.modelIdentifier;
    deriveOptions.model = {
      modelIdentifier: resolvedIdentifier,
      completion: (params) => modelService.generateChatCompletion({
        caller: 'flujo',
        modelIdentifier: params.modelIdentifier,
        messages: params.messages,
        temperature: params.temperature,
      }),
    };
  }

  return deriveSecretProposals(scanEntities, deriveOptions);
}

/** A pickable candidate value for the wizard's "Add a secret manually" picker (#285). */
export interface SecretValueCandidate {
  /** Grouping source: 'flow' | 'model' | 'plannedExecution' (derived from the location prefix). */
  source: string;
  /** Dotted location path back to the field (from the scan extractor). */
  location: string;
  /** The literal string value the user may choose to redact. */
  text: string;
}

/**
 * Enumerate pickable candidate values for the wizard's manual-secret picker
 * (issue #285). Reuses the SAME secure content extractor as secret derivation
 * (`extractScanTargets`), which is the choke-point guaranteeing model API keys
 * and MCP env/header VALUES are never emitted — only plaintext already present
 * in flow/model/planned-execution config. No new scanning logic; pure I/O
 * wrapper over the resolved selection. Deduped by text, longest-first so the
 * most specific values surface first.
 */
export async function scanTargetsForSelection(
  selection: PackageSelection,
): Promise<SecretValueCandidate[]> {
  const { resolved, entities } = await resolvePackageSelection(selection);
  const scanEntities = restrictToResolved(resolved, entities);
  const targets: ScanTarget[] = extractScanTargets(scanEntities);

  const seen = new Set<string>();
  const candidates: SecretValueCandidate[] = [];
  for (const t of targets) {
    if (seen.has(t.text)) continue;
    seen.add(t.text);
    const source = t.location.split(':')[0] || 'other';
    candidates.push({ source, location: t.location, text: t.text });
  }
  candidates.sort((a, b) => b.text.length - a.text.length);
  return candidates;
}
