/**
 * Package install orchestrator (issue #198).
 *
 * The single source of truth that BOTH the REST route and the Browse-tab UI
 * call. Pure orchestration — no HTTP concerns. It sequences:
 *
 *   fetch + validate manifest (against the real #192 `flujoPackageSchema` /
 *   `FlujoPackage` — NOT a separate ad hoc schema; see note below)
 *     -> (consent preview, when not yet granted)
 *     -> MCP servers (by reference)
 *     -> models
 *     -> flows (fresh, deterministic ids + reference remapping)
 *     -> planned executions (remapped flowId, created DISABLED)
 *     -> summary
 *
 * NOTE: this used to validate against a bespoke schema in
 * `@/shared/types/packages/manifest` (plural "packages") that was never
 * reconciled with the actual #192 manifest format the publish side
 * (`buildPackage.ts` / the wizard, `@/shared/types/package` singular) produces
 * — every real published package failed "Invalid package manifest" on
 * install. Fixed by validating with `flujoPackageSchema` / `FlujoPackage`
 * (the same types the wizard and registry backstop already use) instead.
 *
 * Fail-soft: an app or model whose REQUIRED secret is missing is installed and
 * waits for it instead of aborting the whole install; only an invalid manifest or a fetch failure fails
 * the install outright. Idempotent: re-installing the same package updates
 * entities in place (deterministic ids for flows / planned executions; display
 * name for models; server name for MCP servers) rather than duplicating them.
 *
 * Secrets posture: secret VALUES are used to build env / API keys and are NEVER
 * written to the summary, the ledger, or any log.
 */
import type {
  PackageEntityType,
  InstallEntityRef,
  InstallServerResult,
  PackageDeclarationSource,
  PackageDeclarationInfo,
  PackageServerInfo,
  PackageFlowInfo,
  PackageTriggerInfo,
  InstallStepStatus,
  InstallStep,
  InstallPreview,
  InstallSummary,
} from '@/shared/types/package/install';
import { refusal, type Refusal } from '@/shared/refusal';
export type { InstallStep, InstallSummary } from '@/shared/types/package/install';
import { createHash } from 'node:crypto';
import sortBy from 'lodash/sortBy';
import { v4 as uuidv4 } from 'uuid';
import { createLogger } from '@/utils/logger';
import { stableStringify } from '@/backend/services/scheduler/triggers/pollEvaluators';
import { loadItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import { answersOnlyThere } from '@/shared/types/package/package.serialize';
import { readPackage } from '@/shared/types/package/package.read';
import type { PackagedModelExtras } from '@/shared/types/package/fileFields';
import { SECRET_PLACEHOLDER_REGEX } from '@/shared/types/package/constants';
import type {
  FlujoPackage,
  PackagedFlow,
  PackagedMcpServer,
  PackagedModel,
  PackagedPlannedExecution,
} from '@/shared/types/package/package';
import type { EnvDeclaration, McpInstallOrigin } from '@/shared/types/package/installOrigin';
import {
  effectiveName,
  validateRenameMap,
  type RenameCandidate,
} from '@/utils/shared/packageRename';
import { fetchPackageManifest, findNewestVersion } from './packageRegistry';
import { compareVersions } from '../../../../bin/versions.mjs';
import { plainMcpValues } from '@/utils/mcp/values';
import { installRegistryServer, prepareRegistryServerRuntime } from '@/backend/services/mcp/registryInstall';
import { startInstallation } from '@/backend/services/mcp/appInstallations';
import type { SharedValues } from '@/backend/utils/resolveGlobalVars';
import { isRepositoryGone } from '@/utils/git/repositoryGone';
import { installGithubServer, parseGithubRepositoryReference, prepareGithubServerRuntime } from '@/backend/services/mcp/githubInstall';
import { modelService } from '@/backend/services/model';
import { keyNeededAt } from '@/backend/services/model/storedKey';
import { flowService } from '@/backend/services/flow';
import { mcpService } from '@/backend/services/mcp';
import { currentAppNames } from '@/backend/services/mcp/appNames';
import { getSchedulerService } from '@/backend/services/scheduler';
import { deleteFlowAndMoveUses, findFlowUsage, needingAnotherFlow, usesFlow } from '@/backend/services/flow/flowDeletion';
import { deleteMcpServerAndMoveUses, findMcpServerUsage, needingAnotherApp } from '@/backend/services/mcp/serverDeletion';
import type { SharedEditor } from '@/backend/services/sharedItems/guard';
import type { PackageUninstallPlan, PackageUsage } from '@/shared/types/package/uninstall';
import { changeInstallRecords, shiftPackageAppNames, withAppNamesHere } from './installRecords';
import { PackageChanges, partKey, takeOver, type KeptChange, type Settings, type Together } from './keepChanges';
import { savePackagedFlow } from './savePackagedFlow';
import { at, buildDependencyIndex, serverSecretRefs } from './valueUses';
import {
  checkPackagePlan,
  findPackageUsage,
  packageFlowPlan,
  packageServerPlan,
  packageUsageIsEmpty,
  packageUsageTouchesPersonaAutomations,
  type PackageLeaving,
} from './uninstallUsage';
import type { Model } from '@/shared/types/model';
import { needsNoKey } from '@/shared/types/model/connection';
import { keyDestinationNames } from '@/shared/types/model/keyDestination';
import type { ModelAdapter, ModelProvider } from '@/shared/types/model/provider';
import type { Flow } from '@/shared/types/flow';
import { isBoundToAgentWithMemory, isPersonaControlledPlannedExecution } from '@/shared/types/plannedExecution';
import type { MCPServerConfig, MCPStreamableConfig, EnvVarValue, MCPHeaderValue } from '@/shared/types/mcp';
import { remapFlowModelBindings } from '@/utils/shared/flowModelReplacement';
import { stepUsesApp } from '@/utils/shared/whereUsed';
import { deterministicExecutionId, hasConflictingFlowClaim, resolvePackageFlowIds } from './packageFlowIdentity';
import { appsNotHere, automationHere, extrasHere } from './idsHere';
import { manifestOfFile, versionHere, withNameOfItsOwn } from './packageFromFile';
import { propertyOf } from '@/shared/utils/records';
import type { DeletedSummary } from '@/shared/types/trash';
import { putInTrash } from '@/backend/services/trash';
import { deletedSummary } from '@/backend/services/trash/deletedSummary';
import { withPackageOperation } from './packageOperations';

const log = createLogger('backend/services/packages/installPackage');

export interface InstallPackageInput {
  /** A package of the directory, or one that came as a file. */
  source: 'registry' | 'file';
  packageId?: string;
  version?: string;
  /** What the file holds. */
  manifest?: unknown;
  /** Instead of the file: the name of a package that came from one, to install it again. */
  packageName?: string;
  /** Secret values keyed by manifest secret name. Never logged / persisted. */
  secrets?: Record<string, string>;
  /** Package-local model id -> id of an already installed model to substitute. */
  modelMappings?: Record<string, string>;
  /**
   * Bulk display-name renames (issue #407). Keys are manifest-local flow ids
   * and manifest planned-execution NAMES. Only display names change —
   * deterministic ids, webhook identities and flow-event topics stay derived
   * from the original manifest values so reinstall/uninstall stay stable.
   */
  renames?: {
    flows?: Record<string, string>;
    plannedExecutions?: Record<string, string>;
  };
  /**
   * When false (or omitted) the orchestrator performs a DRY RUN: it validates
   * the manifest and returns a consent preview WITHOUT mutating anything. The
   * REST route passes `true` (the request itself is the consent).
   */
  consentGranted?: boolean;
  /**
   * The `reviewDigest` from the dry-run the person approved. When present, the
   * install refuses a manifest that differs from the reviewed one, so the
   * install and build commands that run are exactly the ones that were shown.
   */
  reviewDigest?: string;
}

/** Fingerprint of a validated manifest, independent of JSON key order. */
export function packageReviewDigest(manifest: unknown): string {
  return createHash('sha256').update(stableStringify(manifest)).digest('hex');
}

export interface PackageInstallRecord {
  packageName: string;
  /** The package in the registry, to look for newer versions. */
  packageId?: string;
  /** What the file held that the package came from. The directory knows nothing about it. */
  file?: FlujoPackage;
  /** Package model → the installed model the person chose instead of it. */
  modelMappings?: Record<string, string>;
  version: string;
  installedAt: string;
  summary: InstallSummary;
  entities: {
    flows: Record<string, string>;
    models: Record<string, string>;
    servers: string[];
    plannedExecutions: string[];
  };
  /**
   * Per-entity provenance (issue #211): newly created ids, plus retained
   * package-created flow ownership across re-installs, as
   * opposed to entities it merely adopted/updated in place (e.g. a pre-existing
   * model matched by displayName). Uninstall only deletes created entities.
   * Optional so ledgers written before this field (3.27.0) still parse.
   */
  created?: {
    flows: string[];               // installed flow ids newly created
    models: string[];              // model ids newly created (addModel)
    servers: string[];             // server names newly installed
    plannedExecutions: string[];   // execution ids newly created (no conflict)
  };
  /** What the package set in its automations, apps and AI models: the next update tells by it what the person changed. */
  packaged?: Record<string, Settings>;
  /** What the last update left as the person had it, so that the package's can still be taken, and given back. */
  kept?: Record<string, KeptChange>;
  /** When each agent was last saved as the package has it: its version from then tells the next update what the person changed. */
  agentsSavedAt?: Record<string, number>;
}
export type PackageInstallsFile = Record<string, PackageInstallRecord>;
/** What the trash keeps of a package itself; its flows, apps and models are entries under it. */
export type DeletedPackage = PackageInstallRecord;
type LedgerCreated = NonNullable<PackageInstallRecord['created']>;

interface FlowInstallIdentity {
  idMap: Record<string, string>;
  retainedIds: Record<string, string>;
  existingIds: ReadonlySet<string>;
  ownedCreatedIds: ReadonlySet<string>;
}

// ---------------------------------------------------------------------------
// Uninstall (issue #211)
// ---------------------------------------------------------------------------

export interface PackageEntityRef {
  kind: 'flow' | 'model' | 'server' | 'plannedExecution';
  /** Entity id (server name for MCP servers). */
  id: string;
  /** Human-friendly label (displayName / flow name), when known. */
  label?: string;
  /** Why it was skipped / errored (e.g. 'not found', 'adopted-not-created'). */
  reason?: string;
}

export interface UninstallSummary {
  packageName: string;
  /** false when at least one delete primitive returned a hard error. */
  ok: boolean;
  hasErrors: boolean;
  removed: PackageEntityRef[];   // entities actually deleted
  skipped: PackageEntityRef[];   // already gone, or intentionally preserved
  errors: PackageEntityRef[];    // delete primitive returned success:false (real error)
  /** What the removal did, for the sentence beside "Undo". */
  deleted?: DeletedSummary;
  /**
   * Set when a plan no longer covers every place outside the package that uses
   * its flows or apps (#1389).
   */
  usage?: PackageUsage;
  /** Why the uninstall stopped before removing anything, in plain words. */
  refusal?: Refusal;
}

export interface InstalledPackageInfo {
  packageName: string;
  packageId?: string;
  /** It came as a file, so no newer version is looked for. */
  fromFile?: true;
  version: string;
  /** The newest version in the registry, when it is newer than the installed one. */
  newVersion?: string;
  installedAt: string;
  /** The apps it brought, by their names. */
  apps: string[];
  /** The apps of it nothing is known about yet, so that there is nothing to show or start. */
  notHere: { name: string; reason: string }[];
  entityCounts: { flows: number; models: number; servers: number; plannedExecutions: number };
}

export interface PackageUninstallInspection {
  exists: boolean;
  /** True when uninstall would delete at least one currently Persona-targeted plan. */
  requiresPersonaControl: boolean;
  /** True when answering the places outside the package changes an automation that runs a Persona. */
  answersTouchPersonaAutomations: boolean;
}

export interface UninstallPackageOptions {
  /** Set only by a route that already passed the strict-loopback boundary. */
  allowPersonaPlannedExecutions?: boolean;
  /** The person's answers for places outside the package that use its flows or apps. */
  plan?: PackageUninstallPlan | null;
  editor?: SharedEditor | null;
}

// ---------------------------------------------------------------------------
// Deterministic ids (idempotent re-installs)
// ---------------------------------------------------------------------------

function manifestContainsPersonaTarget(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const executions = (value as { plannedExecutions?: unknown }).plannedExecutions;
  if (!Array.isArray(executions)) return false;
  return executions.some(isBoundToAgentWithMemory);
}

async function hasProtectedExecutionCollision(
  manifest: Pick<FlujoPackage, 'name' | 'plannedExecutions'>,
): Promise<boolean> {
  const scheduler = getSchedulerService();
  for (const execution of manifest.plannedExecutions ?? []) {
    const existing = await scheduler.get(deterministicExecutionId(manifest.name, execution.name));
    if (isPersonaControlledPlannedExecution(existing)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Secret-placeholder resolution ({{secret.NAME}} -> the supplied value)
// ---------------------------------------------------------------------------

/**
 * Deep-replace every `{{secret.NAME}}` occurrence in a value with the supplied
 * secret's value. A placeholder whose secret wasn't provided is left as-is
 * (fail-soft, matching the rest of the install posture — the dependent entity
 * still installs, just with the placeholder unresolved).
 */
function resolveSecretPlaceholders<T>(value: T, secrets: Record<string, string>): T {
  // Only strings change, and they stay strings, so the copy has the input's shape.
  return resolvePlaceholdersIn(value, secrets) as T;
}

function resolvePlaceholdersIn(value: unknown, secrets: Record<string, string>): unknown {
  if (typeof value === 'string') {
    if (!value.includes('{{secret.')) return value;
    const re = new RegExp(SECRET_PLACEHOLDER_REGEX.source, 'g');
    return value.replace(re, (match, name: string) =>
      Object.prototype.hasOwnProperty.call(secrets, name) ? secrets[name] : match,
    );
  }
  if (Array.isArray(value)) return value.map((v) => resolvePlaceholdersIn(v, secrets));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value)
      .map(([key, item]) => [key, resolvePlaceholdersIn(item, secrets)]));
  }
  return value;
}

// ---------------------------------------------------------------------------
// requiredGlobals (host `${global:VAR}` bindings the package expects)
// ---------------------------------------------------------------------------

function globalsOfValue(value: unknown, out: Set<string>): void {
  const serialized = (() => {
    try {
      return JSON.stringify(value ?? '');
    } catch {
      return '';
    }
  })();
  const re = /\$\{global:([A-Za-z0-9_.-]+)\}/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(serialized)) !== null) out.add(match[1]);
}

/** Which of `requiredGlobals` are NOT currently set as a host global env var. */
async function computeMissingGlobals(
  manifest: FlujoPackage,
  modelMappings?: Record<string, string>,
): Promise<string[]> {
  const requiredGlobals = new Set(manifest.requiredGlobals ?? []);
  for (const global of manifest.globals ?? []) {
    if (global.required) requiredGlobals.add(global.name);
  }
  if (requiredGlobals.size === 0) return [];
  const mappedIds = new Set(
    Object.entries(modelMappings ?? {})
      .filter(([, target]) => Boolean(target))
      .map(([id]) => id),
  );
  if (mappedIds.size > 0) {
    const mappedGlobals = new Set<string>();
    const keptGlobals = new Set<string>();
    for (const model of manifest.models ?? []) {
      const bucket = mappedIds.has(model.id) ? mappedGlobals : keptGlobals;
      if (model.apiKeyRef.kind === 'global') bucket.add(model.apiKeyRef.var);
      globalsOfValue([model, manifest.modelExtras?.[model.id]], bucket);
    }
    if (mappedGlobals.size > 0) {
      for (const server of manifest.mcpServers ?? []) {
        for (const decl of [...server.envDeclarations, ...(server.headerDeclarations ?? [])]) {
          if (decl.globalVar) keptGlobals.add(decl.globalVar);
        }
        globalsOfValue(server, keptGlobals);
      }
      globalsOfValue(manifest.flows, keptGlobals);
      globalsOfValue(manifest.plannedExecutions, keptGlobals);
      for (const name of mappedGlobals) {
        if (!keptGlobals.has(name)) requiredGlobals.delete(name);
      }
    }
  }
  if (requiredGlobals.size === 0) return [];
  const stored = await loadItem<SharedValues>(StorageKey.GLOBAL_ENV_VARS, {});
  return [...requiredGlobals].filter((name) => !Object.hasOwn(stored, name) || !plainMcpValues(stored)[name]);
}

// ---------------------------------------------------------------------------
// Bulk display-name renames (issue #407)
// ---------------------------------------------------------------------------

/** Keep only well-formed string entries so a hostile body cannot smuggle values in. */
function sanitizeRenameRecord(value: unknown): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry === 'string') out[key] = entry.trim();
  }
  return out;
}

function flowRenameCandidates(manifest: FlujoPackage): RenameCandidate[] {
  return (manifest.flows ?? []).map((f) => ({
    key: f.flow?.id ?? '',
    original: f.flow?.name ?? '',
    kind: 'flow' as const,
  }));
}

function executionRenameCandidates(manifest: FlujoPackage): RenameCandidate[] {
  return (manifest.plannedExecutions ?? []).map((p) => ({
    key: p.name,
    original: p.name,
    kind: 'plannedExecution' as const,
  }));
}

/**
 * Re-run the wizard's rename validation on the server. Host entities this
 * package already owns (unambiguous ledger mappings) are excluded from the collision set
 * so a re-install never collides with itself.
 */
async function collectRenameErrors(
  manifest: FlujoPackage,
  flowRenames: Record<string, string>,
  executionRenames: Record<string, string>,
): Promise<string[]> {
  const flowCandidates = flowRenameCandidates(manifest);
  const executionCandidates = executionRenameCandidates(manifest);
  if (Object.keys(flowRenames).length === 0 && Object.keys(executionRenames).length === 0) return [];

  let existingFlowNames: string[] = [];
  try {
    const ledger = await loadItem<PackageInstallsFile>(StorageKey.PACKAGE_INSTALLS, {});
    const owned = Object.hasOwn(ledger, manifest.name) ? ledger[manifest.name].entities?.flows ?? {} : {};
    const ownedFlowIds = new Set(Object.entries(owned)
      .filter(([localId, flowId]) => !hasConflictingFlowClaim(ledger, manifest.name, localId, flowId))
      .map(([, flowId]) => flowId));
    const flows = await flowService.loadFlows();
    existingFlowNames = (flows ?? [])
      .filter((f) => !ownedFlowIds.has(f.id))
      .map((f) => f.name)
      .filter((n): n is string => typeof n === 'string');
  } catch (err) {
    log.warn('installPackage: failed to load flows for rename validation', err);
  }

  let existingExecutionNames: string[] = [];
  try {
    // The scheduler is mocked in tests — tolerate a service without `list()`.
    const scheduler = getSchedulerService();
    if (typeof scheduler?.list === 'function') {
      const ownedIds = new Set(executionCandidates.map((c) => deterministicExecutionId(manifest.name, c.key)));
      const executions: unknown = await scheduler.list();
      existingExecutionNames = (Array.isArray(executions) ? executions : [])
        .map((entry) => propertyOf(entry, 'execution'))
        .filter((execution) => {
          const id = propertyOf(execution, 'id');
          return typeof id !== 'string' || !ownedIds.has(id);
        })
        .map((execution) => propertyOf(execution, 'name'))
        .filter((n): n is string => typeof n === 'string');
    }
  } catch (err) {
    log.warn('installPackage: failed to load planned executions for rename validation', err);
  }

  return [
    ...validateRenameMap(flowRenames, flowCandidates, {
      existingNames: existingFlowNames,
      label: 'flow rename',
    }),
    ...validateRenameMap(executionRenames, executionCandidates, {
      existingNames: existingExecutionNames,
      label: 'trigger rename',
    }),
  ];
}

// ---------------------------------------------------------------------------
// Ordered install steps (issue #407)
// ---------------------------------------------------------------------------

const savedKeyStays = (place: string) => {
  const refusal = keyNeededAt(place);
  return { note: refusal.error, refusal };
};

const waitsFor = (names: string[]) => `Asks for ${names.join(', ')}. Enter it on the Apps page.`;

/**
 * Project the summary buckets back onto the manifest's real execution order so
 * the wizard can render "what happened, in order" with one terminal status per
 * packaged entity. Derived (rather than emitted inline) so the install
 * primitives, their idempotency and their fail-soft posture stay untouched.
 */
export function buildInstallSteps(
  manifest: FlujoPackage,
  summary: InstallSummary,
  renames: { flows?: Record<string, string>; plannedExecutions?: Record<string, string> } = {},
  modelMappings: Record<string, string> = {},
): InstallStep[] {
  const steps: InstallStep[] = [];
  let order = 0;
  const next = (step: Omit<InstallStep, 'order'>): void => {
    order += 1;
    steps.push({ order, ...step });
  };

  next({
    phase: 'manifest',
    name: `${manifest.name} v${manifest.version}`,
    status: 'ok',
    detail: 'Manifest validated',
  });

  // Servers keep manifest order in `summary.servers`.
  for (const server of summary.servers) {
    const status: InstallStepStatus = server.error
      ? 'failed'
      : server.disabled
        ? 'disabled'
        : server.needsEnv?.length
          ? 'needs-key'
          : server.replaced
            ? 'updated'
            : server.alreadyExisted
              ? 'adopted'
              : server.installed
                ? 'created'
                : 'skipped';
    const detail =
      server.error ??
      (server.needsEnv && server.needsEnv.length > 0
        ? waitsFor(server.needsEnv)
        : status === 'disabled' ? 'Switched off, as in the package' : undefined);
    next({
      phase: 'server',
      entityType: 'server',
      name: server.localName,
      status,
      ...(server.serverName ? { id: server.serverName } : {}),
      ...(status === 'needs-key' ? { needs: server.needsEnv } : {}),
      ...(server.keptOld ? { note: 'old-app-stays' as const } : server.error && isRepositoryGone(server.error) ? { note: 'address-gone' as const } : status === 'disabled' ? { note: 'app-is-off' as const } : {}),
      ...(detail ? { detail } : {}),
    });
  }

  const find = (type: PackageEntityType, name: string): { status: InstallStepStatus; ref?: InstallEntityRef } => {
    const match = (bucket: InstallEntityRef[]) => bucket.find((r) => r.type === type && r.name === name);
    const failed = match(summary.skipped);
    const disabled = match(summary.disabled);
    const updated = match(summary.updated);
    const created = match(summary.created);
    if (disabled) return { status: type === 'model' ? 'needs-key' : 'disabled', ref: disabled };
    if (failed) return { status: 'skipped', ref: failed };
    if (updated) return { status: 'updated', ref: updated };
    if (created) return { status: 'created', ref: created };
    return { status: 'skipped' };
  };

  for (const model of manifest.models ?? []) {
    const name = model.displayName || model.name;
    const found = find('model', name);
    const status = modelMappings[model.id] ? 'adopted' : found.status;
    const { ref } = found;
    next({
      phase: 'model',
      entityType: 'model',
      name,
      status,
      ...(ref?.id ? { id: ref.id } : {}),
      ...(ref?.needs ? { needs: ref.needs } : {}),
      ...(ref?.refusal ? { refusal: ref.refusal } : {}),
      ...(status === 'skipped' && answersOnlyThere(model) ? { note: 'only-there' as const } : {}),
      ...(ref?.note ? { detail: ref.note } : status === 'skipped' ? { detail: 'Not reported by the installer' } : {}),
    });
  }

  for (const packaged of manifest.flows ?? []) {
    const original = packaged.flow?.name ?? '';
    const shown = effectiveName(renames.flows, packaged.flow?.id ?? '', original);
    const { status, ref } = find('flow', shown);
    next({
      phase: 'flow',
      entityType: 'flow',
      name: shown,
      status,
      ...(ref?.id ? { id: ref.id } : {}),
      ...(ref?.note ? { detail: ref.note } : status === 'skipped' ? { detail: 'Not reported by the installer' } : {}),
    });
  }

  for (const pe of manifest.plannedExecutions ?? []) {
    const shown = effectiveName(renames.plannedExecutions, pe.name, pe.name);
    const { status, ref } = find('plannedExecution', shown);
    next({
      phase: 'plannedExecution',
      entityType: 'plannedExecution',
      name: shown,
      status,
      ...(ref?.id ? { id: ref.id } : {}),
      ...(ref?.note ? { detail: ref.note } : status === 'skipped' ? { detail: 'Not reported by the installer' } : {}),
    });
  }

  return steps;
}

// ---------------------------------------------------------------------------
// Orchestrator
// ---------------------------------------------------------------------------

/** Another file with the same name may have got it while this one waited. Then this one takes the next. */
async function installFilePackage(input: InstallPackageInput, manifest: FlujoPackage): Promise<InstallSummary> {
  const nameNow = async () => (await withNameOfItsOwn(manifest)).name;
  let name = await nameNow();
  for (;;) {
    const summary = await withPackageOperation(name, async () => {
      const free = await nameNow();
      if (free === name) return installPackageInTurn(input, name);
      name = free;
      return undefined;
    });
    if (summary) return summary;
  }
}

export function installPackage(input: InstallPackageInput): Promise<InstallSummary> {
  return installPackageInTurn(input);
}

async function installPackageInTurn(input: InstallPackageInput, operationName?: string): Promise<InstallSummary> {
  const empty = (): InstallSummary => ({
    ok: false,
    dryRun: input.consentGranted !== true,
    created: [],
    updated: [],
    skipped: [],
    disabled: [],
    servers: [],
    errors: [],
    missingGlobals: [],
  });

  // 1. Fetch the manifest.
  let raw: unknown;
  try {
    raw = input.source === 'file' ? await manifestOfFile(input) : await fetchPackageManifest(input.packageId ?? '', input.version);
  } catch (err) {
    const s = empty();
    s.errors.push(`Failed to fetch package "${input.packageId}": ${err instanceof Error ? err.message : String(err)}`);
    return s;
  }

  // Defense in depth before schema parsing: registry content must never carry
  // workspace-local Persona identity or Behavior binding fields. Keep this
  // explicit check even though the shared schema rejects them, so a future
  // parser/refactor cannot silently turn package install into a Persona target
  // selection API.
  if (manifestContainsPersonaTarget(raw)) {
    const s = empty();
    s.errors.push('Invalid package manifest: Persona-targeted planned executions are not portable.');
    return s;
  }

  // 2. Validate against the real #192 schema.
  const read = readPackage(raw);
  if (!read.ok) {
    const s = empty();
    s.problem = read.problem;
    s.errors.push('Invalid package manifest.', ...read.errors);
    return s;
  }
  const reviewDigest = packageReviewDigest(read.package);
  const named = input.source === 'file'
    ? operationName ? { ...read.package, name: operationName } : await withNameOfItsOwn(read.package)
    : read.package;
  const manifest = await withAppNamesHere(named);

  const secrets = input.secrets ?? {};
  const secretProvided = (name: string): boolean =>
    Object.prototype.hasOwnProperty.call(secrets, name) && `${secrets[name] ?? ''}`.length > 0;
  const secretRequired = (name: string): boolean =>
    (manifest.secrets ?? []).some((s) => s.name === name && s.required === true);

  // 2b. Bulk display-name renames (issue #407): validated identically on the
  //     client and here, so a hand-crafted request cannot bypass the wizard.
  const flowRenames = sanitizeRenameRecord(input.renames?.flows);
  const executionRenames = sanitizeRenameRecord(input.renames?.plannedExecutions);
  const renameErrors = await collectRenameErrors(manifest, flowRenames, executionRenames);

  // 3. Consent preview (dry-run): no mutations.
  const providedOrSet = await secretsProvidedOrSet(manifest, secretProvided);
  if (input.consentGranted !== true) {
    return {
      ok: true,
      dryRun: true,
      package: { name: manifest.name, version: manifest.version, ...(manifest.publisher ? { publisher: manifest.publisher } : {}) },
      preview: {
        ...await buildPreview(manifest, providedOrSet, { flowRenames, executionRenames, renameErrors }),
        modelMappings: await suggestedModels(manifest),
        missingGlobals: await computeMissingGlobals(manifest),
        ...await versionHere(manifest.name),
        missingApps: await appsNotHere(manifest),
        leftOut: read.leftOut,
      },
      reviewDigest,
      created: [],
      updated: [],
      skipped: [],
      disabled: [],
      servers: [],
      errors: [],
      missingGlobals: [],
    };
  }

  if (!operationName) {
    if (input.source === 'file') return installFilePackage(input, read.package);
    return withPackageOperation(manifest.name, () => installPackageInTurn(input, manifest.name));
  }

  // The registry is fetched again for the install. A package that changed after
  // the review could run install or build commands the person never saw, so
  // refuse before touching the host. Opening the package again shows the new
  // version for review; nothing is left blocked.
  if (input.reviewDigest !== undefined && input.reviewDigest !== reviewDigest) {
    const s = empty();
    s.dryRun = false;
    s.errors.push('This package changed after you reviewed it. Open it again to review the current version, then install.');
    return s;
  }

  // A rename the user asked for must never be silently dropped: refuse BEFORE
  // touching the host rather than installing under the original names.
  if (renameErrors.length > 0) {
    const s = empty();
    s.dryRun = false;
    s.errors.push(...renameErrors);
    return s;
  }

  // A Persona plan may occupy the deterministic id created by an older package
  // install. Re-install must not update/disable that protected plan as an
  // incidental conflict resolution. Preflight every id before installing any
  // server/model/flow so denial is all-or-none.
  if (await hasProtectedExecutionCollision(manifest)) {
    const s = empty();
    s.dryRun = false;
    s.errors.push('Package install conflicts with a protected workspace execution.');
    return s;
  }

  // Resolve every flow identity before installing servers/models or changing
  // schedules. Retained legacy IDs remain valid only for one recorded owner.
  let flowIdentity: FlowInstallIdentity;
  let previous: PackageInstallRecord | undefined;
  try {
    const ledger = await loadItem<PackageInstallsFile>(StorageKey.PACKAGE_INSTALLS, {});
    previous = Object.hasOwn(ledger, manifest.name) ? ledger[manifest.name] : undefined;
    const existingIds = new Set((await flowService.loadFlows()).map((flow) => flow.id));
    const retainedIds = resolvePackageFlowIds(manifest.name, Object.keys(previous?.entities?.flows ?? {}), ledger, existingIds);
    const retainedFlowIds = new Set(Object.values(retainedIds));
    const previouslyCreated = previous?.created === undefined ? [...retainedFlowIds] : previous.created.flows;
    flowIdentity = {
      idMap: resolvePackageFlowIds(manifest.name, (manifest.flows ?? []).map((flow) => flow.flow.id), ledger, existingIds),
      retainedIds,
      existingIds,
      ownedCreatedIds: new Set(previouslyCreated.filter((id) => retainedFlowIds.has(id))),
    };
  } catch {
    const s = empty();
    s.dryRun = false;
    s.errors.push('Package flow identities conflict or their ownership could not be verified.');
    return s;
  }

  const installedModels = await modelService.loadModels();
  const packageModelIds = new Set((manifest.models ?? []).map((model) => model.id));
  const installedModelsById = new Map(installedModels.map((model) => [model.id, model]));
  for (const [packageModelId, installedModelId] of Object.entries(input.modelMappings ?? {})) {
    if (!packageModelIds.has(packageModelId) || !installedModelsById.has(installedModelId)) {
      const s = empty();
      s.errors.push(`Invalid model mapping: "${packageModelId}" -> "${installedModelId}"`);
      return s;
    }
  }

  const summary: InstallSummary = {
    ok: true,
    dryRun: false,
    package: { name: manifest.name, version: manifest.version, ...(manifest.publisher ? { publisher: manifest.publisher } : {}) },
    created: [],
    updated: [],
    skipped: [],
    disabled: [],
    servers: [],
    errors: [],
    missingGlobals: await computeMissingGlobals(manifest, input.modelMappings),
  };

  // Resolve {{secret.NAME}} placeholders in free-text content (prompts,
  // descriptions, promptTemplates, ...) BEFORE installing models/flows/planned
  // executions — otherwise the placeholder survives verbatim into the
  // installed entity instead of the value the user just supplied.
  const resolvedFlows = (manifest.flows ?? []).map((f) => resolveSecretPlaceholders(f, secrets));
  const publicFlows = (manifest.flows ?? []).map((f) => ({ id: f.flow.id, name: f.flow.name }));

  const ledgerEntities: PackageInstallRecord['entities'] = {
    flows: Object.assign(Object.create(null), flowIdentity.retainedIds),
    models: Object.assign(Object.create(null), previous?.entities?.models),
    servers: [...previous?.entities?.servers ?? []],
    plannedExecutions: [...previous?.entities?.plannedExecutions ?? []],
  };
  const ledgerCreated: LedgerCreated = {
    flows: [...flowIdentity.ownedCreatedIds],
    models: [...previous?.created?.models ?? []],
    servers: previous ? serverNamesRemovedByUninstall(previous) : [],
    plannedExecutions: previous ? plannedExecutionIdsRemovedByUninstall(previous) : [],
  };

  const changes = new PackageChanges(previous?.packaged, previous?.agentsSavedAt);

  // Snapshot MCP server names + configs that pre-exist BEFORE we install any,
  // so remote (upsert) servers can be classified created-vs-adopted for uninstall,
  // and registry servers with matching name can be adopted in place.
  const existingServerNames = new Set<string>();
  const existingServerConfigs = new Map<string, MCPServerConfig>();
  try {
    const configs = await mcpService.loadServerConfigs();
    if (Array.isArray(configs)) {
      for (const c of configs) {
        existingServerNames.add(c.name);
        existingServerConfigs.set(c.name, c);
      }
    }
  } catch (err) {
    log.warn('installPackage: failed to snapshot existing server names', err);
  }

  // 4. MCP servers (before flows so name-based boundServer references resolve).
  for (const server of manifest.mcpServers ?? []) {
    await installServer(server, {
      packageFolder: manifest.name,
      secrets,
      secretProvided,
      secretRequired,
      summary,
      ledgerEntities,
      ledgerCreated,
      existingServerNames,
      existingServerConfigs,
      previous,
      changes,
    });
  }

  // 5. Models (before flows so id-based boundModel references resolve).
  //    modelIdMap: manifest-local model.id -> the installed model's real id,
  //    so flow nodes' `properties.boundModel` (which binds by id) can be
  //    remapped in step 6 — otherwise every process node bound to a packaged
  //    model comes out "unbound" after install (the model gets a fresh id).
  const modelIdMap: Record<string, { id: string; name: string }> = Object.create(null);
  const chosenModels = new Map(Object.entries(input.modelMappings ?? {}));
  const modelIds = new Map((manifest.models ?? []).filter((model) => !answersOnlyThere(model)).map((model): [string, string] =>
    [model.id, chosenModels.get(model.id) ?? modelHere(installedModels, model, manifest.name, previous)?.id ?? uuidv4()]));
  // A model that only names others is saved after them.
  const inOrder = sortBy(manifest.models ?? [], (model) => manifest.modelExtras?.[model.id]?.fallbackPolicy !== undefined);
  for (const model of inOrder) {
    const mappedModelId = chosenModels.get(model.id);
    if (mappedModelId) {
      const mappedModel = installedModelsById.get(mappedModelId)!;
      modelIdMap[model.id] = { id: mappedModel.id, name: mappedModel.name };
      summary.skipped.push({
        type: 'model',
        name: model.displayName || model.name,
        id: mappedModel.id,
        note: `Uses your model "${mappedModel.displayName || mappedModel.name}"`,
      });
      continue;
    }
    const id = modelIds.get(model.id);
    if (!id) {
      summary.skipped.push({ type: 'model', name: model.displayName || model.name });
      continue;
    }
    const installed = await installModel(model, id, extrasHere(manifest.modelExtras?.[model.id], modelIds), {
      packageFolder: manifest.name,
      secrets,
      secretProvided,
      secretRequired,
      summary,
      ledgerEntities,
      ledgerCreated,
      existingServerNames,
      existingServerConfigs,
      previous,
      changes,
    });
    if (installed) modelIdMap[model.id] = installed;
  }

  // 6. Flows — fresh deterministic ids + internal reference remapping.
  const flowIdMap = await installFlows(manifest.name, resolvedFlows, publicFlows, flowIdentity, modelIdMap, modelIds, summary, ledgerEntities, ledgerCreated, changes, previous, flowRenames);

  // 7. Planned executions — remapped flowId, created DISABLED.
  for (const pe of manifest.plannedExecutions ?? []) {
    await installPlannedExecution(automationHere(pe, manifest, flowIdMap, modelIds), manifest.name, secrets, summary, ledgerEntities, ledgerCreated, changes, executionRenames);
  }
  await rememberNewServers(manifest, summary, changes);
  if (changes.told.length > 0) summary.kept = changes.told;
  if (changes.agents.length > 0) summary.agents = changes.agents;

  const turnedOff = await turnOffDroppedAutomations(manifest, previous, summary);

  // 7b. Ordered, per-entity outcomes for the install wizard.
  summary.steps = buildInstallSteps(manifest, summary, {
    flows: flowRenames,
    plannedExecutions: executionRenames,
  }, input.modelMappings);
  for (const { name, id } of turnedOff) {
    summary.steps.push({ order: summary.steps.length + 1, phase: 'plannedExecution', entityType: 'plannedExecution', name, id, status: 'disabled', note: 'automation-off' });
  }

  for (const list of [ledgerEntities.servers, ledgerEntities.plannedExecutions, ledgerCreated.models, ledgerCreated.servers, ledgerCreated.plannedExecutions]) {
    list.splice(0, list.length, ...new Set(list));
  }

  // An app that kept its old version keeps the update on offer, so the person can try it again.
  const previousCreatedServers = previous ? serverNamesRemovedByUninstall(previous) : [];
  const oldAppStays = summary.servers.some((server) => server.error && previousCreatedServers.includes(server.localName))
    || Object.values(changes.kept).some(({ oldApp }) => oldApp);

  // 8. Persist the ledger (idempotency + last-summary for the status endpoint).
  try {
    await changeInstallRecords((records) => {
      records[manifest.name] = {
        packageName: manifest.name,
        ...(input.source === 'file'
          ? { file: named, ...(previous?.packageId ? { packageId: previous.packageId } : {}) }
          : { packageId: input.packageId }),
        modelMappings: input.modelMappings,
        version: oldAppStays && previous ? previous.version : manifest.version,
        installedAt: new Date().toISOString(),
        summary,
        entities: ledgerEntities,
        created: ledgerCreated,
        packaged: changes.packaged,
        kept: changes.kept,
        agentsSavedAt: changes.agentsSavedAt,
      };
    });
  } catch (err) {
    log.warn('installPackage: failed to persist install ledger', err);
  }

  return summary;
}

/** Read the last recorded install summary for a package (status endpoint). */
export async function getLastInstallSummary(packageName: string): Promise<InstallSummary | null> {
  const file = await loadItem<PackageInstallsFile>(StorageKey.PACKAGE_INSTALLS, {});
  return Object.prototype.hasOwnProperty.call(file, packageName) ? file[packageName]?.summary ?? null : null;
}

/** List every installed package recorded in the ledger (for the UI list). */
export async function listInstalledPackages(): Promise<InstalledPackageInfo[]> {
  const file = await loadItem<PackageInstallsFile>(StorageKey.PACKAGE_INSTALLS, {});
  return Object.values(file).map((record) => ({
    packageName: record.packageName,
    ...(record.packageId ? { packageId: record.packageId } : {}),
    ...(!record.packageId && record.file ? { fromFile: true as const } : {}),
    version: record.version,
    installedAt: record.installedAt,
    apps: record.entities?.servers ?? [],
    notHere: (record.summary?.servers ?? [])
      .filter(({ installed, localName }) => !installed && !record.entities?.servers?.includes(localName))
      .map(({ localName: name, error: reason = '' }) => ({ name, reason })),
    entityCounts: {
      flows: Object.keys(record.entities?.flows ?? {}).length,
      models: Object.keys(record.entities?.models ?? {}).length,
      servers: (record.entities?.servers ?? []).length,
      plannedExecutions: (record.entities?.plannedExecutions ?? []).length,
    },
  }));
}

/** The installed packages with what the registry offers now. A package the registry cannot tell about stays as it is. */
export async function listInstalledPackagesWithUpdates(): Promise<InstalledPackageInfo[]> {
  return Promise.all((await listInstalledPackages()).map(async (pkg) => {
    if (pkg.fromFile) return pkg;
    const latest = await findNewestVersion(pkg.packageId, pkg.packageName);
    return latest && latest.version !== pkg.version && !(compareVersions(latest.version, pkg.version) < 0)
      ? { ...pkg, packageId: latest.id, newVersion: latest.version }
      : pkg;
  }));
}

// ---------------------------------------------------------------------------
// Uninstall orchestrator (issue #211)
// ---------------------------------------------------------------------------

/** A delete primitive's error text that means "the entity is already gone". */
function isNotFoundError(error: string | undefined): boolean {
  if (!error) return false;
  return /not found|no planned execution with id|does not exist/i.test(error);
}

function serverNamesRemovedByUninstall(record: PackageInstallRecord): string[] {
  const names = Array.isArray(record.entities?.servers)
    ? record.entities.servers.filter((name): name is string => typeof name === 'string')
    : [];
  if (record.created === undefined) return [...new Set(names)];
  const createdNames = new Set(
    Array.isArray(record.created.servers)
      ? record.created.servers.filter((name): name is string => typeof name === 'string')
      : [],
  );
  return [...new Set(names.filter((name) => createdNames.has(name)))];
}

function plannedExecutionIdsRemovedByUninstall(record: PackageInstallRecord): string[] {
  const ids = Array.isArray(record.entities?.plannedExecutions)
    ? record.entities.plannedExecutions.filter((id): id is string => typeof id === 'string')
    : [];
  if (record.created === undefined) return [...new Set(ids)];
  const createdIds = new Set(
    Array.isArray(record.created.plannedExecutions)
      ? record.created.plannedExecutions.filter((id): id is string => typeof id === 'string')
      : [],
  );
  return [...new Set(ids.filter((id) => createdIds.has(id)))];
}

async function protectedPlannedExecutionsForUninstall(
  record: PackageInstallRecord,
): Promise<string[]> {
  const scheduler = getSchedulerService();
  const protectedIds: string[] = [];
  for (const id of plannedExecutionIdsRemovedByUninstall(record)) {
    if (isPersonaControlledPlannedExecution(await scheduler.get(id))) protectedIds.push(id);
  }
  return protectedIds;
}

function sharedWithOtherPackages(file: PackageInstallsFile, packageName: string): {
  servers: Set<string>;
  models: Set<string>;
} {
  const others = Object.entries(file)
    .filter(([other]) => other !== packageName)
    .map(([, record]) => record);
  return {
    servers: new Set(others.flatMap((other) => other.entities?.servers ?? [])),
    models: new Set(
      others.flatMap((other) => [
        ...Object.values(other.entities?.models ?? {}),
        ...Object.values(other.modelMappings ?? {}),
      ]),
    ),
  };
}

/** What an uninstall removes: only what the install created, when the ledger says so. */
function leavingFor(
  record: PackageInstallRecord,
  shared: { servers: ReadonlySet<string> } = { servers: new Set() },
): PackageLeaving {
  const created = record.created;
  const createdOnly = (ids: string[], createdIds: string[] | undefined) => (
    created ? ids.filter((id) => createdIds?.includes(id)) : ids
  );
  return {
    flowIds: createdOnly(Object.values(record.entities?.flows ?? {}), created?.flows),
    serverNames: serverNamesRemovedByUninstall(record).filter((id) => !shared.servers.has(id)),
    executionIds: plannedExecutionIdsRemovedByUninstall(record),
  };
}

/** Side-effect-free route preflight; never returns Persona ids or bindings. */
export async function inspectPackageUninstall(
  packageName: string,
): Promise<PackageUninstallInspection> {
  const file = await loadItem<PackageInstallsFile>(StorageKey.PACKAGE_INSTALLS, {});
  const record = Object.prototype.hasOwnProperty.call(file, packageName) ? file[packageName] : undefined;
  if (!record) return { exists: false, requiresPersonaControl: false, answersTouchPersonaAutomations: false };
  const usage = await findPackageUsage(packageName, leavingFor(record, sharedWithOtherPackages(file, packageName))).catch(() => null);
  return {
    exists: true,
    requiresPersonaControl: (await protectedPlannedExecutionsForUninstall(record)).length > 0,
    answersTouchPersonaAutomations: usage ? packageUsageTouchesPersonaAutomations(usage) : false,
  };
}

/**
 * Reverse a package install (issue #211).
 *
 * Reads the install ledger and deletes ONLY the entities the install actually
 * CREATED — never entities it adopted/updated in place (e.g. a pre-existing
 * model matched by displayName). Fail-soft: an already-deleted entity is a
 * `skipped`, not an `error`; a single thrown exception can't abort the batch.
 * Idempotent: once the ledger entry is removed a second call is a clean no-op.
 *
 * Order: planned executions -> flows -> servers -> models (delete dependents
 * before dependencies; models last since flows may reference them).
 *
 * Everything goes to the trash as one entry, so that "Undo" brings the whole
 * package back. What is used outside the package is removed too, as when it is
 * deleted by hand (#1389); `options.plan` can move those places first.
 */
export function uninstallPackage(
  packageName: string,
  options: UninstallPackageOptions = {},
): Promise<UninstallSummary> {
  return withPackageOperation(packageName, () => uninstallPackageInTurn(packageName, options));
}

async function uninstallPackageInTurn(
  packageName: string,
  options: UninstallPackageOptions,
): Promise<UninstallSummary> {
  const summary: UninstallSummary = {
    packageName,
    ok: true,
    hasErrors: false,
    removed: [],
    skipped: [],
    errors: [],
  };

  const file = await loadItem<PackageInstallsFile>(StorageKey.PACKAGE_INSTALLS, {});
  const record = Object.prototype.hasOwnProperty.call(file, packageName) ? file[packageName] : undefined;
  if (!record) {
    // Unknown package / already uninstalled: clean no-op.
    return summary;
  }

  // Re-evaluate inside the mutating service to close the route-preflight race
  // and keep direct service callers fail-closed. No entity of any kind is
  // removed before this all-or-none authorization decision.
  const protectedExecutionIds = await protectedPlannedExecutionsForUninstall(record);
  if (protectedExecutionIds.length > 0 && !options.allowPersonaPlannedExecutions) {
    summary.ok = false;
    summary.hasErrors = true;
    summary.errors.push({
      kind: 'plannedExecution',
      id: 'protected',
      reason: 'Persona-targeted planned executions require strict-loopback control.',
    });
    return summary;
  }

  // A colliding legacy ID can be referenced by several installs. Retain all
  // entities and the ledger rather than deleting an arbitrarily chosen owner.
  if (Object.entries(record.entities?.flows ?? {}).some(([localId, flowId]) =>
    hasConflictingFlowClaim(file, packageName, localId, flowId))) {
    summary.ok = false;
    summary.hasErrors = true;
    summary.errors.push({ kind: 'flow', id: 'conflicting', reason: 'Package flow ownership requires reconciliation before uninstall.' });
    return summary;
  }

  const created = record.created;
  const hasProvenance = created !== undefined;
  const plan = options.plan ?? null;
  const editor = options.editor ?? null;
  const shared = sharedWithOtherPackages(file, packageName);
  const leaving = leavingFor(record, shared);

  const refuse = (reason: Refusal): UninstallSummary => {
    summary.ok = false;
    summary.hasErrors = true;
    summary.refusal = reason;
    return summary;
  };
  const stopInUse = async (usage: PackageUsage | null): Promise<UninstallSummary> => {
    try {
      summary.usage = usage ?? await findPackageUsage(packageName, leaving);
    } catch (err) {
      log.warn('uninstallPackage: could not re-read where the package is used', err);
      return refuse(refusal('OPTIONS_CHANGED', 'Something started using this package while it was being removed. Remove it again to choose what each place uses.'));
    }
    summary.ok = false;
    summary.hasErrors = true;
    return summary;
  };

  let usage: PackageUsage | undefined;
  try {
    usage = await findPackageUsage(packageName, leaving);
  } catch (err) {
    log.warn('uninstallPackage: could not check where the package is used', err);
    if (plan) return refuse({ error: "Could not check where this package's flows and apps are used. Nothing was removed. Try again in a moment." });
  }
  if (plan && usage && !packageUsageIsEmpty(usage)) {
    const check = checkPackagePlan(usage, plan);
    if (check === 'unanswered') return stopInUse(usage);
    if (check) return refuse(refusal('PACKAGE_UNINSTALL_REFUSED', check));
  }
  const deleted = deletedSummary(
    (flow) => usesFlow(flow, leaving.flowIds)
      || flow.nodes.some((node) => leaving.serverNames.some((name) => stepUsesApp(node, name))),
    plan || !usage ? [] : [...usage.flows.flatMap(needingAnotherFlow), ...usage.servers.flatMap(needingAnotherApp)],
  );
  const trashId = uuidv4();

  // Classify a delete primitive's result into the symmetric summary.
  const classify = (
    res: { success: boolean; error?: string },
    ref: PackageEntityRef,
  ): void => {
    if (res.success) {
      summary.removed.push(ref);
    } else if (isNotFoundError(res.error)) {
      summary.skipped.push({ ...ref, reason: 'not found' });
    } else {
      summary.errors.push({ ...ref, reason: res.error ?? 'delete failed' });
    }
  };

  // Wrap a delete so a thrown exception becomes an errors[] entry, never aborts.
  const runDelete = async (
    ref: PackageEntityRef,
    fn: () => Promise<{ success: boolean; error?: string }>,
  ): Promise<void> => {
    try {
      classify(await fn(), ref);
    } catch (err) {
      summary.errors.push({ ...ref, reason: err instanceof Error ? err.message : String(err) });
    }
  };

  const scheduler = getSchedulerService();

  // 1. Planned executions. Package-owned deterministic ids: safe to remove even
  //    for legacy ledgers without provenance.
  for (const id of record.entities?.plannedExecutions ?? []) {
    const ref: PackageEntityRef = { kind: 'plannedExecution', id };
    if (hasProvenance && !created!.plannedExecutions.includes(id)) {
      summary.skipped.push({ ...ref, reason: 'adopted-not-created' });
      continue;
    }
    await runDelete(ref, () => scheduler.delete(id, trashId));
  }

  // 'in-use' only answers a plan that no longer covers every place outside the package.
  const runCheckedDelete = async (
    ref: PackageEntityRef,
    fn: () => Promise<{ status: 'deleted' | 'not-found' | 'in-use' } | { status: 'refused'; error: string }>,
  ): Promise<boolean> => {
    try {
      const outcome = await fn();
      if (outcome.status === 'deleted') summary.removed.push(ref);
      else if (outcome.status === 'not-found') summary.skipped.push({ ...ref, reason: 'not found' });
      else if (outcome.status === 'refused') summary.errors.push({ ...ref, reason: outcome.error });
      return outcome.status === 'in-use';
    } catch (err) {
      summary.errors.push({ ...ref, reason: err instanceof Error ? err.message : String(err) });
      return false;
    }
  };

  // 2. Flows. Package-owned deterministic ids: safe to remove even for legacy
  //    ledgers without provenance.
  for (const [localId, flowId] of Object.entries(record.entities?.flows ?? {})) {
    const ref: PackageEntityRef = { kind: 'flow', id: flowId, label: localId };
    if (hasProvenance && !created!.flows.includes(flowId)) {
      summary.skipped.push({ ...ref, reason: 'adopted-not-created' });
      continue;
    }
    const placesChanged = await runCheckedDelete(ref, async () => {
      const usage = await findFlowUsage(flowId);
      if (!usage) return { status: 'not-found' };
      return deleteFlowAndMoveUses(flowId, plan && packageFlowPlan(usage, leaving, plan), editor, trashId);
    });
    if (placesChanged) return stopInUse(null);
  }

  // 3. MCP servers. Registry servers use package-owned names; remote servers are
  //    an upsert on a package-declared name. Safe to remove for legacy ledgers.
  for (const name of record.entities?.servers ?? []) {
    const ref: PackageEntityRef = { kind: 'server', id: name };
    if (hasProvenance && !created!.servers.includes(name)) {
      summary.skipped.push({ ...ref, reason: 'adopted-not-created' });
      continue;
    }
    if (shared.servers.has(name)) {
      summary.skipped.push({ ...ref, reason: 'shared-with-package' });
      continue;
    }
    const placesChanged = await runCheckedDelete(ref, async () => {
      const usage = await findMcpServerUsage(name);
      if (!usage) return { status: 'not-found' };
      return deleteMcpServerAndMoveUses(name, plan && packageServerPlan(usage, leaving, plan), editor, trashId);
    });
    if (placesChanged) return stopInUse(null);
  }

  // 4. Models (last). CRITICAL: install ADOPTS pre-existing models by displayName
  //    and updates them in place — those must NEVER be deleted. Without
  //    provenance (legacy 3.27.0 ledger) we conservatively skip ALL models.
  for (const [displayName, modelId] of Object.entries(record.entities?.models ?? {})) {
    const ref: PackageEntityRef = { kind: 'model', id: modelId, label: displayName };
    if (!hasProvenance) {
      summary.skipped.push({ ...ref, reason: 'legacy-ledger-no-provenance' });
      continue;
    }
    if (!created!.models.includes(modelId)) {
      summary.skipped.push({ ...ref, reason: 'adopted-not-created' });
      continue;
    }
    if (shared.models.has(modelId)) {
      summary.skipped.push({ ...ref, reason: 'shared-with-package' });
      continue;
    }
    await runDelete(ref, () => modelService.deleteModel(modelId, trashId));
  }

  summary.hasErrors = summary.errors.length > 0;
  summary.ok = !summary.hasErrors;

  // Fail-soft persistence: only drop the ledger entry when nothing hard-errored,
  // so the user can retry. On errors, keep the record for a retry; what is
  // already deleted then stands in the trash by itself.
  if (!summary.hasErrors) {
    const entry = { id: trashId, kind: 'package', itemId: packageName, label: packageName };
    await putInTrash<DeletedPackage>({ ...entry, payload: record });
    summary.deleted = { ...deleted, trashId };
    const initialCreatedServers = new Set(hasProvenance ? created!.servers : record.entities?.servers ?? []);
    const initialCreatedModels = new Set(created?.models ?? []);
    let latestRecord: PackageInstallRecord = record;
    const stillSharedServers = new Set<string>();
    const stillSharedModels = new Set<string>();
    const orphanedServers: string[] = [];
    const orphanedModels: string[] = [];
    try {
      await changeInstallRecords((records) => {
        latestRecord = records[packageName] ?? record;
        delete records[packageName];
        const remaining = Object.values(records);
        const ownedServersNow = latestRecord.created
          ? latestRecord.created.servers
          : latestRecord.entities?.servers ?? [];
        const ownedModelsNow = latestRecord.created?.models ?? [];
        const toCheckServers = ownedServersNow.filter(
          (name) => shared.servers.has(name) || !initialCreatedServers.has(name),
        );
        const toCheckModels = ownedModelsNow.filter(
          (id) => shared.models.has(id) || !initialCreatedModels.has(id),
        );
        for (const serverName of toCheckServers) {
          if (remaining.some((other) => other.created?.servers.includes(serverName))) {
            stillSharedServers.add(serverName);
            continue;
          }
          const nextOwner = remaining.find((other) => other.entities?.servers?.includes(serverName));
          if (nextOwner) {
            stillSharedServers.add(serverName);
            if (nextOwner.created) nextOwner.created.servers.push(serverName);
          } else {
            orphanedServers.push(serverName);
          }
        }
        for (const modelId of toCheckModels) {
          if (remaining.some((other) => other.created?.models.includes(modelId))) {
            stillSharedModels.add(modelId);
            continue;
          }
          const nextOwner = remaining.find((other) =>
            Object.values(other.entities?.models ?? {}).includes(modelId)
            || Object.values(other.modelMappings ?? {}).includes(modelId),
          );
          if (nextOwner) {
            stillSharedModels.add(modelId);
            if (nextOwner.created) {
              nextOwner.created.models.push(modelId);
              if (!Object.values(nextOwner.entities?.models ?? {}).includes(modelId)) {
                const label =
                  Object.entries(latestRecord.entities?.models ?? {}).find(([, id]) => id === modelId)?.[0] ?? modelId;
                nextOwner.entities.models[label] = modelId;
              }
            }
          } else {
            orphanedModels.push(modelId);
          }
        }
      });
    } catch (err) {
      log.warn('uninstallPackage: failed to delete ledger entry', err);
    }
    for (const name of orphanedServers) {
      summary.skipped = summary.skipped.filter(
        (s) => !(s.kind === 'server' && (s.id === name && (s.reason === 'shared-with-package' || s.reason === 'adopted-not-created'))),
      );
      await runCheckedDelete({ kind: 'server', id: name }, async () => {
        const currentUsage = await findMcpServerUsage(name);
        if (!currentUsage) return { status: 'not-found' };
        return deleteMcpServerAndMoveUses(name, null, editor, trashId);
      });
    }
    for (const modelId of orphanedModels) {
      const label = Object.entries(latestRecord.entities?.models ?? {}).find(([, id]) => id === modelId)?.[0];
      summary.skipped = summary.skipped.filter(
        (s) => !(s.kind === 'model' && s.id === modelId && (s.reason === 'shared-with-package' || s.reason === 'adopted-not-created')),
      );
      await runDelete({ kind: 'model', id: modelId, ...(label ? { label } : {}) }, () =>
        modelService.deleteModel(modelId, trashId),
      );
    }
    summary.hasErrors = summary.errors.length > 0;
    summary.ok = !summary.hasErrors;
    if (stillSharedServers.size + stillSharedModels.size + orphanedServers.length + orphanedModels.length > 0) {
      const latestCreated = latestRecord.created;
      await putInTrash<DeletedPackage>({
        ...entry,
        payload: {
          ...latestRecord,
          ...(latestCreated ? {
            created: {
              ...latestCreated,
              servers: latestCreated.servers.filter((name) => !stillSharedServers.has(name)),
              models: latestCreated.models.filter((id) => !stillSharedModels.has(id)),
            },
          } : {}),
        },
      });
    }
  }

  return summary;
}

/** Brings the record of a deleted package back, unless the package was installed again. */
export async function restoreInstalledPackage(record: DeletedPackage, deletedAt?: number): Promise<void> {
  const names = deletedAt !== undefined && record.entities?.servers?.length
    ? await currentAppNames(record.entities.servers, deletedAt)
    : new Map<string, string>();
  const next = names.size > 0 ? structuredClone(record) : record;
  if (names.size > 0) shiftPackageAppNames(next, names);
  await changeInstallRecords((records) => { records[next.packageName] ??= next; });
}

// ---------------------------------------------------------------------------
// Preview
// ---------------------------------------------------------------------------

function serverSource(server: PackagedMcpServer): string {
  const origin = server.installOrigin;
  if (origin.sourceType === 'remote') return `remote:${origin.url}`;
  return `${origin.sourceType}:${origin.ref ?? origin.name ?? server.name}`;
}

// ---------------------------------------------------------------------------
// Inspection builders (issue #407)
// ---------------------------------------------------------------------------

/**
 * Derive a SAFE, absolute http(s) link for a packaged server so the wizard can
 * show "where does this come from". Anything that is not a plain http(s) URL
 * (javascript:, data:, file:, ...) is dropped rather than rendered.
 */
export function safeOriginLink(origin: McpInstallOrigin): string | undefined {
  const candidates = [origin.url, origin.ref].filter(
    (v): v is string => typeof v === 'string' && v.trim() !== '',
  );
  for (const candidate of candidates) {
    const value = candidate.trim();
    try {
      const url = new URL(value);
      if (url.protocol === 'https:' || url.protocol === 'http:') return url.toString();
      continue;
    } catch {
      // Not an absolute URL — fall through to the shorthand handling below.
    }
    if (origin.sourceType === 'github' && /^[\w.-]+\/[\w.-]+$/.test(value)) {
      return `https://github.com/${value}`;
    }
  }
  return undefined;
}

function describeDeclarations(
  declarations: EnvDeclaration[],
  manifest: FlujoPackage,
  secretProvided: (name: string) => boolean,
): PackageDeclarationInfo[] {
  return declarations.map((decl) => {
    const source: PackageDeclarationSource = decl.secretRef
      ? 'secret'
      : decl.globalVar
        ? 'global'
        : decl.globalTemplate
          ? 'template'
          : 'environment';
    return {
      name: decl.name,
      isSecret: decl.isSecret === true,
      source,
      ...(decl.secretRef ? { secretRef: decl.secretRef } : {}),
      ...(decl.globalVar ? { globalVar: decl.globalVar } : {}),
      required: decl.secretRef
        ? (manifest.secrets ?? []).some((s) => s.name === decl.secretRef && s.required === true)
        : decl.globalVar
          ? (manifest.globals ?? []).some((g) => g.name === decl.globalVar && g.required === true)
          : false,
      provided: decl.secretRef ? secretProvided(decl.secretRef) : false,
    };
  });
}

function buildServerDetails(
  manifest: FlujoPackage,
  secretProvided: (name: string) => boolean,
): PackageServerInfo[] {
  return (manifest.mcpServers ?? []).map((server) => {
    const origin = server.installOrigin;
    const link = safeOriginLink(origin);
    return {
      localName: server.name,
      transport: server.transport,
      sourceType: origin.sourceType,
      source: serverSource(server),
      ...(link ? { link } : {}),
      ...(origin.ref ? { ref: origin.ref } : {}),
      ...(origin.gitRef ? { gitRef: origin.gitRef } : {}),
      ...(origin.subdirectory ? { subdirectory: origin.subdirectory } : {}),
      ...(origin.installCommand ? { installCommand: origin.installCommand } : {}),
      ...(origin.buildCommand ? { buildCommand: origin.buildCommand } : {}),
      ...(origin.url ? { url: origin.url } : {}),
      disabled: server.disabled === true,
      ...(server.folder ? { folder: server.folder } : {}),
      argTemplates: (server.argTemplates ?? []).map((a) => ({ index: a.index, value: a.value })),
      env: describeDeclarations(server.envDeclarations ?? [], manifest, secretProvided),
      headers: describeDeclarations(server.headerDeclarations ?? [], manifest, secretProvided),
      requiredEnvMissing: serverSecretRefs(server).filter(
        (name) =>
          (manifest.secrets ?? []).some((sec) => sec.name === name && sec.required) && !secretProvided(name),
      ),
    };
  });
}

function buildFlowDetails(
  manifest: FlujoPackage,
  flowRenames: Record<string, string>,
): PackageFlowInfo[] {
  return (manifest.flows ?? []).map((packaged) => {
    const flow = packaged.flow;
    const nodes = Array.isArray(flow?.nodes) ? flow.nodes : [];
    const edges = Array.isArray(flow?.edges) ? flow.edges : [];
    const info: PackageFlowInfo = {
      localId: flow?.id ?? '',
      name: flow?.name ?? '',
      effectiveName: effectiveName(flowRenames, flow?.id ?? '', flow?.name ?? ''),
      nodeCount: nodes.length,
      edgeCount: edges.length,
      nodeSummary: nodes.map((node) => {
        const n = node as { id?: unknown; type?: unknown; data?: { label?: unknown; type?: unknown } };
        return {
          id: typeof n.id === 'string' ? n.id : '',
          type: typeof n.type === 'string' ? n.type : typeof n.data?.type === 'string' ? n.data.type : 'unknown',
          label: typeof n.data?.label === 'string' ? n.data.label : (typeof n.id === 'string' ? n.id : ''),
        };
      }),
      graph: null,
      ...(packaged.references ? { references: packaged.references } : {}),
    };

    // The graph payload is manifest content only — the schema already forbids
    // encrypted blobs and secret VALUES, so it is safe to hand to the
    // read-only canvas. Serialize defensively: a cyclic/oversized graph must
    // degrade to the textual summary, never break the whole preview.
    try {
      const serialized = JSON.stringify({ nodes, edges });
      if (serialized.length > 2_000_000) {
        info.graphError = 'graph too large to preview';
      } else {
        info.graph = JSON.parse(serialized) as { nodes: unknown[]; edges: unknown[] };
      }
    } catch (err) {
      info.graphError = err instanceof Error ? err.message : String(err);
    }
    return info;
  });
}

/** Human-readable, secret-free description of one packaged trigger. */
function describeTrigger(trigger: unknown): { type: string; details: Array<{ label: string; value: string }> } {
  const t = (trigger ?? {}) as Record<string, unknown>;
  const type = typeof t.type === 'string' ? t.type : 'unknown';
  const details: Array<{ label: string; value: string }> = [];
  const push = (label: string, value: unknown) => {
    if (value === undefined || value === null || value === '') return;
    if (typeof value === 'object') {
      details.push({ label, value: JSON.stringify(value) });
      return;
    }
    details.push({ label, value: String(value) });
  };

  switch (type) {
    case 'schedule':
      push('cron', t.cron);
      push('timezone', t.timezone);
      push('catchUp', t.catchUp);
      break;
    case 'webhook':
      // NEVER expose the shared secret — only whether one is required.
      push('token', typeof t.token === 'string' && t.token !== '' ? 'provided by package' : 'generated on install');
      push('allowExternal', t.allowExternal === true);
      break;
    case 'file-watch':
      push('path', t.path);
      push('events', Array.isArray(t.events) ? t.events.join(', ') : undefined);
      break;
    case 'mcp-poll':
      push('server', t.serverName);
      push('tool', t.toolName);
      push('intervalMs', t.intervalMs);
      break;
    case 'mcp-event':
      push('server', t.serverName);
      push('event', t.eventName);
      break;
    case 'url-watch':
      push('url', t.url);
      push('intervalMs', t.intervalMs);
      break;
    case 'flow-event':
      push('source', t.source);
      push('on', Array.isArray(t.on) ? t.on.join(', ') : undefined);
      push('maxChainDepth', t.maxChainDepth);
      break;
    default:
      break;
  }
  return { type, details };
}

function buildTriggerDetails(
  manifest: FlujoPackage,
  executionRenames: Record<string, string>,
): PackageTriggerInfo[] {
  const flowNames = new Map(
    (manifest.flows ?? []).map((f) => [f.flow?.id ?? '', f.flow?.name ?? '']),
  );
  return (manifest.plannedExecutions ?? []).map((pe) => {
    const described = describeTrigger((pe as { trigger?: unknown }).trigger);
    const flowName = flowNames.get(pe.flowId);
    const ai = manifest.models?.find(({ id }) => id === pe.modelId);
    return {
      key: pe.name,
      name: pe.name,
      effectiveName: effectiveName(executionRenames, pe.name, pe.name),
      triggerType: described.type,
      flowLocalId: pe.flowId,
      ...(flowName ? { flowName } : {}),
      ...(ai ? { modelName: ai.displayName || ai.name } : {}),
      enabledAfterInstall: false as const,
      details: described.details,
    };
  });
}

/** An update keeps the models chosen before; a first install uses the model of the same name that is already here. */
async function suggestedModels(manifest: FlujoPackage): Promise<Record<string, string>> {
  const installed = await modelService.loadModels();
  const ledger = await loadItem<PackageInstallsFile>(StorageKey.PACKAGE_INSTALLS, {});
  const previous = Object.hasOwn(ledger, manifest.name) ? ledger[manifest.name] : undefined;
  return Object.fromEntries((manifest.models ?? []).flatMap((model) => {
    const chosen = previous?.modelMappings?.[model.id];
    if (installed.some((candidate) => candidate.id === chosen)) return [[model.id, chosen!]];
    if (previous?.entities && Object.hasOwn(previous.entities.models, model.displayName || model.name)) return [[model.id, '']];
    const here = findPackagedModel(installed, model, manifest.name);
    return here ? [[model.id, here.id]] : [];
  }));
}

/** Where the apps and AIs that are here already send their values after the update, when the person changed that place. */
async function placesHere(manifest: FlujoPackage, models: Model[]): Promise<Parameters<typeof buildDependencyIndex>[1]> {
  const previous = (await loadItem<PackageInstallsFile>(StorageKey.PACKAGE_INSTALLS, {}))[manifest.name];
  const configs = await mcpService.loadServerConfigs().catch(() => []);
  const changes = new PackageChanges(previous?.packaged);
  const places = new Map<string, ReturnType<typeof at>>();
  const addressOf = (app: object) => 'serverUrl' in app ? String(app.serverUrl) : 'websocketUrl' in app ? String(app.websocketUrl) : undefined;
  for (const { name } of manifest.mcpServers ?? []) {
    const here = Array.isArray(configs) ? configs.find((config) => config.name === name) : undefined;
    const part = { type: 'server' as const, id: name };
    const before = changes.before(part);
    if (here && (!before?.transport || addressOf(before) !== addressOf(here))) places.set(partKey(part), at(addressOf(here)));
  }
  for (const model of manifest.models ?? []) {
    const here = modelHere(models, model, manifest.name, previous);
    if (!here) continue;
    const part = { type: 'model' as const, id: here.id };
    const { settings } = takeOver(changes.before(part), changes.now(part, modelProgram(model)), here, ONE_AI);
    places.set(partKey({ type: 'model', id: model.id }), { addresses: keyDestinationNames({ ...here, ...settings }) });
  }
  return places;
}

async function buildPreview(
  manifest: FlujoPackage,
  secretProvided: (name: string) => boolean,
  options: {
    flowRenames?: Record<string, string>;
    executionRenames?: Record<string, string>;
    renameErrors?: string[];
  } = {},
): Promise<Omit<InstallPreview, 'missingGlobals'>> {
  const installedModels = await modelService.loadModels();
  const flowRenames = options.flowRenames ?? {};
  const executionRenames = options.executionRenames ?? {};
  const dependencies = await buildDependencyIndex(manifest, await placesHere(manifest, installedModels));
  const storedGlobals = await loadItem<Record<string, unknown>>(StorageKey.GLOBAL_ENV_VARS, {});
  return {
    info: {
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      ...(manifest.description ? { description: manifest.description } : {}),
      ...(manifest.author ? { author: manifest.author } : {}),
      ...(manifest.publisher ? { publisher: manifest.publisher } : {}),
      tags: manifest.tags ?? [],
    },
    serverDetails: buildServerDetails(manifest, secretProvided),
    flowDetails: buildFlowDetails(manifest, flowRenames),
    triggerDetails: buildTriggerDetails(manifest, executionRenames),
    secretDetails: (manifest.secrets ?? []).map((s) => ({
      key: s.name,
      ...(s.description ? { description: s.description } : {}),
      required: s.required === true,
      provided: secretProvided(s.name),
      usedBy: dependencies.secrets.get(s.name) ?? [],
    })),
    globalDetails: (manifest.globals ?? []).map((g) => ({
      name: g.name,
      ...(g.description ? { description: g.description } : {}),
      required: g.required === true,
      isSecret: g.isSecret === true,
      present: Object.prototype.hasOwnProperty.call(storedGlobals ?? {}, g.name),
      usedBy: dependencies.globals.get(g.name) ?? [],
    })),
    ...(options.renameErrors && options.renameErrors.length > 0
      ? { renameErrors: options.renameErrors }
      : {}),
    servers: (manifest.mcpServers ?? []).map((s) => ({
      localName: s.name,
      source: serverSource(s),
      ...(s.installOrigin.sourceType === 'github' && s.installOrigin.installCommand
        ? { installCommand: s.installOrigin.installCommand }
        : {}),
      ...(s.installOrigin.sourceType === 'github' && s.installOrigin.buildCommand
        ? { buildCommand: s.installOrigin.buildCommand }
        : {}),
      requiredEnvMissing: serverSecretRefs(s).filter(
        (name) => (manifest.secrets ?? []).some((sec) => sec.name === name && sec.required) && !secretProvided(name),
      ),
    })),
    models: (manifest.models ?? []).map((m) => ({
      id: m.id,
      displayName: m.displayName || m.name,
      ...(answersOnlyThere(m) ? { onlyThere: true as const } : {}),
      ...(m.apiKeyRef.kind === 'global'
        ? { apiKeyFrom: `\${global:${m.apiKeyRef.var}}` }
        : m.apiKeyRef.kind === 'secret'
          ? { apiKeyFrom: `secret:${m.apiKeyRef.secret}` }
          : {}),
      ...(m.apiKeyRef.kind === 'secret' &&
        (manifest.secrets ?? []).some((sec) => sec.name === (m.apiKeyRef as { secret: string }).secret && sec.required) &&
        !secretProvided((m.apiKeyRef as { secret: string }).secret)
        ? { missingRequiredSecret: true }
        : {}),
    })),
    installedModels: installedModels.map((m) => ({
      id: m.id,
      displayName: m.displayName || m.name,
      name: m.name,
    })),
    flows: (manifest.flows ?? []).map((f) => ({ name: f.flow.name })),
    plannedExecutions: (manifest.plannedExecutions ?? []).map((p) => ({ name: p.name })),
    secrets: (manifest.secrets ?? []).map((s) => ({
      key: s.name,
      ...(s.description ? { label: s.description } : {}),
      required: s.required === true,
      provided: secretProvided(s.name),
    })),
    globals: manifest.globals ?? [],
  };
}

// ---------------------------------------------------------------------------
// Per-entity install helpers
// ---------------------------------------------------------------------------

interface InstallCtx {
  /** All entities owned by this install are organized under the package name. */
  packageFolder: string;
  secrets: Record<string, string>;
  secretProvided: (name: string) => boolean;
  secretRequired: (name: string) => boolean;
  summary: InstallSummary;
  ledgerEntities: PackageInstallRecord['entities'];
  ledgerCreated: LedgerCreated;
  /** Server names that already existed before this install began. */
  existingServerNames: Set<string>;
  /** Full server configs snapshot taken before install began (for adopt-and-configure). */
  existingServerConfigs: Map<string, MCPServerConfig>;
  /** What the last install of this package recorded. */
  previous?: PackageInstallRecord;
  changes: PackageChanges;
}

/**
 * Which secrets need no answer: given now, or saved by an earlier install everywhere the package uses them. One that is
 * written into a text of the package has to be given again, because the text is replaced.
 */
async function secretsProvidedOrSet(
  manifest: FlujoPackage,
  provided: (name: string) => boolean,
): Promise<(name: string) => boolean> {
  const [configs, models] = await Promise.all([mcpService.loadServerConfigs().catch(() => []), modelService.loadModels()]);
  const texts = JSON.stringify([manifest.models, manifest.flows, manifest.plannedExecutions]);
  const saved = (secret: string): boolean => {
    if (texts.includes(`{{secret.${secret}}}`)) return false;
    const uses = [
      ...(manifest.mcpServers ?? []).flatMap((server) => {
        const existing = Array.isArray(configs) ? configs.find((config) => config.name === server.name) : undefined;
        return [...server.envDeclarations ?? [], ...server.headerDeclarations ?? []]
          .filter((declaration) => declaration.secretRef === secret)
          .map((declaration) => Boolean(existing && savedValue(existing, declaration.name)));
      }),
      ...(manifest.models ?? [])
        .filter((model) => model.apiKeyRef.kind === 'secret' && model.apiKeyRef.secret === secret)
        .map((model) => Boolean(findPackagedModel(models, model, manifest.name)?.ApiKey)),
    ];
    return uses.length > 0 && uses.every(Boolean);
  };
  return (name) => provided(name) || saved(name);
}

const savedValue = (config: MCPServerConfig, name: string): string | undefined => {
  const { headers, env } = config as MCPStreamableConfig;
  return plainMcpValues(env)[name] || plainMcpValues(headers)[name] || undefined;
};

/** The model here that stands for a packaged one. Names may repeat; of several, it is the one this package brought. */
function findPackagedModel(models: Model[], model: Pick<PackagedModel, 'displayName' | 'name'>, packageFolder: string): Model | undefined {
  const alike = models.filter((candidate) => (candidate.displayName ?? '').toLowerCase() === (model.displayName || model.name).toLowerCase());
  return alike.length > 1 ? alike.find((candidate) => candidate.folder === packageFolder) : alike[0];
}

/** Resolved env/header values for one packaged server, plus which required secrets are missing. */
function resolveDeclarations(
  declarations: EnvDeclaration[],
  ctx: Pick<InstallCtx, 'secrets' | 'secretProvided' | 'secretRequired'>,
): { values: Record<string, string>; secretNames: Set<string>; missingRequired: string[] } {
  const { secrets, secretProvided, secretRequired } = ctx;
  const values: Record<string, string> = {};
  const secretNames = new Set<string>();
  const missingRequired: string[] = [];

  for (const decl of declarations) {
    if (decl.secretRef) {
      if (secretProvided(decl.secretRef)) {
        values[decl.name] = secrets[decl.secretRef];
        if (decl.isSecret) secretNames.add(decl.name);
      } else if (secretRequired(decl.secretRef)) {
        missingRequired.push(decl.name);
      }
    } else if (decl.globalVar) {
      values[decl.name] = `\${global:${decl.globalVar}}`;
      // Preserve the secret classification on the installed config even
      // though the value is a portable global reference rather than a package
      // secret. This keeps masking/encryption and future re-exports correct.
      if (decl.isSecret) secretNames.add(decl.name);
    } else if (decl.globalTemplate) {
      values[decl.name] = decl.globalTemplate;
      if (decl.isSecret) secretNames.add(decl.name);
    }
    // No binding: nothing to resolve — the declaration is metadata-only (e.g.
    // documents a var the server reads from its own environment).
  }
  return { values, secretNames, missingRequired };
}

/** What an install would run now, or why it cannot be installed. */
type PreparedServer = { config?: Partial<MCPServerConfig>; error?: string };

/** Whether an installed app comes from another place, or is built another way, than the package says now. */
function comesFromElsewhere(server: PackagedMcpServer, installed: MCPServerConfig): boolean {
  const { installOrigin: origin } = server;
  const { source } = installed;
  if (origin.sourceType !== 'github') {
    return source?.type !== 'registry' || source.registryName !== (origin.ref ?? origin.name) || installed.transport !== server.transport;
  }
  if (source?.type !== 'github') return true;
  try {
    const wanted = parseGithubRepositoryReference(origin.ref ?? '', origin.gitRef);
    return wanted.repositoryUrl !== source.repositoryUrl
      || wanted.ref !== source.ref
      || (origin.subdirectory ?? '') !== (source.subdirectory ?? '')
      || (origin.installCommand !== undefined && origin.installCommand.trim() !== installed._installCommand)
      || (origin.buildCommand !== undefined && origin.buildCommand.trim() !== installed._buildCommand);
  } catch {
    return true;
  }
}

const registryVersion = ({ source }: Partial<MCPServerConfig>) => source?.type === 'registry' ? source.version : undefined;

/** The new state of an app this package installed before, or undefined when it stays as it is or belongs to the person. */
async function replacementFor(server: PackagedMcpServer, ctx: InstallCtx, prepare: () => Promise<PreparedServer>): Promise<PreparedServer | undefined> {
  const installed = ctx.existingServerConfigs.get(server.name);
  if (!installed || !ctx.previous || !serverNamesRemovedByUninstall(ctx.previous).includes(server.name)) return undefined;
  if (comesFromElsewhere(server, installed)) return prepare();
  if (server.installOrigin.sourceType === 'github') return undefined;
  const prepared = await prepare();
  return prepared.config && registryVersion(prepared.config) !== registryVersion(installed) ? prepared : undefined;
}

/** What decides which program or address an app is. */
const PROGRAM = [
  'transport', 'command', 'args', 'cwd', 'rootPath', 'http', 'launch', 'serverUrl', 'websocketUrl', 'source', '_installCommand', '_buildCommand',
] as const;
type AppValues = Record<string, EnvVarValue | MCPHeaderValue>;
const valuesOf = (config: Partial<MCPServerConfig> | undefined) => {
  const { env, headers } = (config ?? {}) as MCPStreamableConfig;
  return { env: env ?? {}, headers: headers ?? {} } as { env: AppValues; headers: AppValues };
};
/** The values of an app the person types. Everything else in it is what the package or the public list sets. */
const typedNames = (server: PackagedMcpServer) => new Set([...server.envDeclarations, ...server.headerDeclarations ?? []]
  .filter(({ secretRef }) => secretRef).map(({ name }) => name));
const setByPackage = (values: AppValues, typed: ReadonlySet<string>): AppValues => Object.fromEntries(
  Object.entries(values).filter(([name]) => !typed.has(name) && plainMcpValues(values)[name]),
);

/** The arguments with the values of the package in their places. An argument the person took out stays out. */
function withArgTemplates(server: PackagedMcpServer, here: readonly string[], before: unknown): { args: string[]; here: string[] } | string {
  const args = [...here];
  const filled = [...here];
  for (const { index, value } of server.argTemplates ?? []) {
    if (index < here.length) args[index] = value;
    else if (Array.isArray(before) && index < before.length) continue;
    else if (index > args.length) return `argument template index ${index} cannot replace a static existing argument`;
    else {
      args.push(value);
      filled.push(value);
    }
  }
  return { args, here: filled };
}

/**
 * Adopt-and-configure: the app is here already, so the package brings what it sets
 * in it now, and what the person changed stays. Values typed for this install win,
 * tagged isSecret for encryption at rest. The app is classified as `updated` (never
 * `created`) so uninstall will skip it. An app this package installed before also
 * gets its `replacement`, and keeps whether it is on. When one part of its program
 * stays, all of it does, so that it still fits together.
 */
async function adoptAndConfigureServer(
  server: PackagedMcpServer,
  ctx: InstallCtx,
  missingRequired: string[],
  resolvedEnv: Record<string, string>,
  secretEnvNames: Set<string>,
  resolvedHeaders: Record<string, MCPHeaderValue> = {},
  replacement?: PreparedServer,
  disabled?: boolean,
): Promise<void> {
  const { packageFolder, summary, ledgerEntities, existingServerConfigs, changes } = ctx;
  const source = serverSource(server);

  const existingConfig = existingServerConfigs.get(server.name);
  if (!existingConfig) {
    // Snapshot was stale — nothing to adopt; skip without error.
    summary.servers.push({ localName: server.name, source, installed: false,
      error: 'server vanished between snapshot and install' });
    summary.skipped.push({ type: 'server', name: server.name,
      note: 'server not found in configs (stale snapshot)' });
    return;
  }

  const stillMissing = missingRequired.filter((name) => !savedValue(existingConfig, name));

  const next = replacement?.config;
  const keptOld = replacement !== undefined && !next;

  const part = { type: 'server' as const, id: server.name, name: existingConfig.givenName ?? server.name };
  const before = changes.before(part);
  const typed = typedNames(server);
  const envNow: AppValues = Object.fromEntries(Object.entries(resolvedEnv)
    .map(([name, value]) => [name, secretEnvNames.has(name) ? { value, metadata: { isSecret: true } } : value]));
  const own = valuesOf(existingConfig);
  const nextValues = valuesOf(next);
  const given = (values: AppValues) => Object.fromEntries(Object.entries(values).filter(([name]) => typed.has(name)));
  const blankIn = (values: AppValues, here: AppValues) => Object.fromEntries(Object.entries(values)
    .filter(([name]) => !here[name] && !plainMcpValues(values)[name]));

  const nextProgram = (next ?? {}) as Settings;
  const program: Settings = Object.fromEntries((next ? PROGRAM : [])
    .filter((name) => nextProgram[name] || before?.[name])
    .map((name) => [name, nextProgram[name]]));
  const templated = !next && !keptOld && server.argTemplates?.length
    ? withArgTemplates(server, (existingConfig as { args?: string[] }).args ?? [], before?.args)
    : undefined;
  const packagedArgs = templated && Array.isArray(before?.args) ? withArgTemplates(server, before.args, undefined) : undefined;
  if (typeof templated === 'string') {
    summary.servers.push({ localName: server.name, source, installed: false, error: templated });
    summary.skipped.push({ type: 'server', name: server.name, note: templated });
    return;
  }

  const setBefore = next ? undefined : valuesOf(before as Partial<MCPServerConfig> | undefined);
  const rest: Settings = {
    env: setByPackage({ ...nextValues.env, ...setBefore?.env, ...envNow }, typed),
    headers: setByPackage({ ...nextValues.headers, ...setBefore?.headers, ...resolvedHeaders }, typed),
    folder: packageFolder,
  };
  const here: Settings = { ...existingConfig, ...own, ...(templated ? { args: templated.here } : {}) };
  const now = { ...rest, ...program, ...(templated ? { args: templated.args } : {}) };
  const merged = takeOver(before, now, here, { decide: next ? PROGRAM : [] });
  const staysOld = merged.stays.length > 0;
  const { env, headers, ...others } = merged.settings as { env: AppValues; headers: AppValues };

  const requiredValues = [...new Set([...existingConfig.requiredValues ?? [], ...next?.requiredValues ?? [], ...stillMissing])];
  const headersNow = { ...blankIn(nextValues.headers, own.headers), ...headers, ...given(resolvedHeaders) };
  const saved = await mcpService.updateServerConfig(
    server.name,
    {
      ...others,
      ...(next ? { disabled: disabled ?? existingConfig.disabled } : {}),
      env: { ...blankIn(nextValues.env, own.env), ...env, ...given(envNow) },
      ...(requiredValues.length > 0 ? { requiredValues } : {}),
      ...(Object.keys(headersNow).length > 0 ? { headers: headersNow } : {}),
    } as Partial<MCPServerConfig>,
  );
  const failed =
    !Array.isArray(saved) &&
    saved &&
    'success' in saved &&
    (saved as { success?: boolean }).success === false;
  if (failed) {
    const error = (saved as { error?: string }).error ?? 'unknown error';
    summary.servers.push({ localName: server.name, source, installed: false, error });
    summary.skipped.push({ type: 'server', name: server.name, note: error });
    return;
  }

  changes.remember(
    part,
    {
      ...rest,
      ...(staysOld ? {} : program),
      ...(typeof packagedArgs === 'object' ? { args: packagedArgs.args } : {}),
    },
    merged, now, staysOld,
  );
  // Classify as updated: uninstall only removes it when an earlier version of this package created it.
  ledgerEntities.servers.push(server.name);
  // NOTE: intentionally NOT adding to ledgerCreated.servers
  summary.servers.push({
    localName: server.name, source, installed: true,
    serverName: server.name, alreadyExisted: true,
    ...(next && !staysOld ? { replaced: true } : {}),
    ...(disabled ? { disabled } : {}),
    ...(keptOld ? { keptOld, error: replacement.error ?? 'unknown error' } : {}),
    ...(stillMissing.length > 0 ? { needsEnv: stillMissing } : {}),
  });
  const note = stillMissing.length > 0
    ? waitsFor(stillMissing)
    : undefined;
  summary.updated.push({
    type: 'server', name: server.name, id: server.name,
    ...(note ? { note } : {}),
  });
}

async function installServer(
  server: PackagedMcpServer,
  ctx: InstallCtx,
): Promise<void> {
  const { secrets, summary, ledgerEntities, ledgerCreated, existingServerNames } = ctx;
  const source = serverSource(server);
  const origin = server.installOrigin;

  const env = resolveDeclarations(server.envDeclarations, ctx);
  const headers = resolveDeclarations(server.headerDeclarations ?? [], ctx);
  const missingRequired = [...env.missingRequired, ...headers.missingRequired];

  const resolvedHeaders: Record<string, MCPHeaderValue> = {};
  for (const [headerName, value] of Object.entries(headers.values)) {
    resolvedHeaders[headerName] = headers.secretNames.has(headerName)
      ? { value, metadata: { isSecret: true } }
      : value;
  }

  if (origin.sourceType === 'github') {
    if (!origin.ref) {
      summary.servers.push({ localName: server.name, source, installed: false, error: 'missing GitHub repository URL' });
      summary.skipped.push({ type: 'server', name: server.name, note: 'installOrigin has no GitHub ref' });
      return;
    }
    const input = {
      name: server.name,
      repositoryUrl: origin.ref,
      ref: origin.gitRef,
      subdirectory: origin.subdirectory,
      installCommand: origin.installCommand,
      buildCommand: origin.buildCommand,
      env: env.values,
      secretEnvNames: [...env.secretNames],
      requiredValues: missingRequired,
      argTemplates: server.argTemplates,
      disabled: server.disabled,
      folder: ctx.packageFolder,
    };
    // Match the registry path's adopt-and-configure semantics. Reinstalling a
    // package must not rebuild or take ownership of a user's existing server,
    // but it must still merge the package's env/folder configuration.
    if (existingServerNames.has(server.name)) {
      const { command } = ctx.existingServerConfigs.get(server.name) as { command?: string };
      const isUnfinished = command === '' && ctx.previous?.created?.servers.includes(server.name) === true;
      await adoptAndConfigureServer(
        isUnfinished ? { ...server, argTemplates: [] } : server,
        ctx,
        missingRequired,
        env.values,
        env.secretNames,
        resolvedHeaders,
        await replacementFor(server, ctx, () => prepareGithubServerRuntime(input)),
      );
      if (isUnfinished) await startInstallation(server.name, 'install');
      return;
    }
    const result = await installGithubServer(input, { stays: true });
    summary.servers.push({
      localName: server.name,
      source,
      installed: result.installed,
      ...(result.serverName ? { serverName: result.serverName } : {}),
      ...(result.alreadyExisted ? { alreadyExisted: true } : {}),
      ...(result.installed && missingRequired.length > 0 ? { needsEnv: missingRequired } : {}),
      ...(result.error ? { error: result.error } : {}),
    });
    if (result.installed) {
      ledgerEntities.servers.push(result.serverName ?? server.name);
      const ref = { type: 'server' as const, name: server.name, id: result.serverName ?? server.name };
      if (result.alreadyExisted) summary.updated.push(ref);
      else {
        ledgerCreated.servers.push(result.serverName ?? server.name);
        if (missingRequired.length > 0) summary.disabled.push({ ...ref, note: waitsFor(missingRequired) });
        else summary.created.push(ref);
      }
    } else {
      summary.skipped.push({ type: 'server', name: server.name, note: result.error ?? 'GitHub install failed' });
    }
    return;
  }

  if (origin.sourceType === 'registry' || origin.sourceType === 'marketplace') {
    const registryName = origin.ref ?? origin.name;
    if (!registryName) {
      summary.servers.push({ localName: server.name, source, installed: false, error: 'missing registry ref' });
      summary.skipped.push({ type: 'server', name: server.name, note: 'installOrigin has no ref/name' });
      return;
    }

    const options = {
      serverName: server.name,
      preferredTransport: server.transport,
      headerOverrides: resolvedHeaders,
      leaveOpen: missingRequired,
      worksGate: false,
      ...(server.argTemplates?.length ? { argTemplates: server.argTemplates } : {}),
    };

    // ADOPT-AND-CONFIGURE: if a server with this name already exists, merge env
    // into it rather than installing a new server from the registry.
    if (existingServerNames.has(server.name)) {
      await adoptAndConfigureServer(
        server,
        ctx,
        missingRequired,
        env.values,
        env.secretNames,
        resolvedHeaders,
        await replacementFor(server, ctx, () => prepareRegistryServerRuntime(registryName, env.values, options)),
      );
      return;
    }

    const result = await installRegistryServer(registryName, env.values, options);
    const entry: InstallServerResult = {
      localName: server.name,
      source,
      installed: result.installed,
      ...(result.serverName ? { serverName: result.serverName } : {}),
      ...(result.alreadyExisted ? { alreadyExisted: true } : {}),
      ...(result.needsEnv ? { needsEnv: result.needsEnv } : {}),
      ...(result.error ? { error: result.error } : {}),
    };
    summary.servers.push(entry);
    if (result.installed) {
      if (result.serverName) {
        await assignServerPackageFolder(result.serverName, ctx.packageFolder);
      }
      if (result.serverName) ledgerEntities.servers.push(result.serverName);
      const ref: InstallEntityRef = { type: 'server', name: server.name, ...(result.serverName ? { id: result.serverName } : {}) };
      if (result.alreadyExisted) summary.updated.push(ref);
      else {
        if (result.serverName) ledgerCreated.servers.push(result.serverName);
        if (result.needsEnv?.length) summary.disabled.push({ ...ref, note: waitsFor(result.needsEnv) });
        else summary.created.push(ref);
        // Tag secret-derived env keys as isSecret for encryption at rest.
        if (result.serverName && env.secretNames.size > 0) {
          await tagSecretEnvKeys(result.serverName, env.values, env.secretNames);
        }
      }
    } else {
      summary.skipped.push({ type: 'server', name: server.name, note: result.error ?? (result.needsEnv ? `needs env: ${result.needsEnv.join(', ')}` : 'not installed') });
    }
    return;
  }

  // Remote (sse / streamable / websocket) — plain config creation.
  const existingConfig = ctx.existingServerConfigs.get(server.name);
  try {
    const config = buildRemoteServerConfig(
      server,
      ctx.packageFolder,
      {
        ...Object.fromEntries((server.envDeclarations ?? []).filter(({ name }) => missingRequired.includes(name)).map(({ name }) => [name, ''])),
        ...env.values,
      },
      missingRequired,
      resolvedHeaders,
      env.secretNames,
    );
    if (existingConfig) {
      const { requiredValues: _open, ...replacement } = config;
      await adoptAndConfigureServer(
        server,
        ctx,
        missingRequired,
        env.values,
        env.secretNames,
        resolvedHeaders,
        { config: replacement },
        existingConfig.disabled === true && !heldBackBefore(existingConfig, server, ctx.previous),
      );
      return;
    }
    const saved = await mcpService.updateServerConfig(server.name, config, { add: true });
    const failed = !Array.isArray(saved) && saved && 'success' in saved && (saved as { success?: boolean }).success === false;
    if (failed) {
      const error = (saved as { error?: string }).error ?? 'unknown error';
      summary.servers.push({ localName: server.name, source, installed: false, error });
      summary.skipped.push({ type: 'server', name: server.name, note: error });
      return;
    }
    ledgerEntities.servers.push(server.name);
    ledgerCreated.servers.push(server.name);
    summary.servers.push({ localName: server.name, source, installed: true, serverName: server.name, ...(missingRequired.length > 0 ? { needsEnv: missingRequired } : {}) });
    const ref: InstallEntityRef = { type: 'server', name: server.name, id: server.name };
    if (missingRequired.length > 0) summary.disabled.push({ ...ref, note: waitsFor(missingRequired) });
    else summary.created.push(ref);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    summary.servers.push({ localName: server.name, source, installed: false, error });
    summary.skipped.push({ type: 'server', name: server.name, note: error });
  }
}

/** How the package set up its new apps, for the next update. When it cannot be read, nobody knows it then and the person is asked. */
async function rememberNewServers(manifest: FlujoPackage, summary: InstallSummary, changes: PackageChanges): Promise<void> {
  const created = summary.servers.filter(({ installed, alreadyExisted }) => installed && !alreadyExisted);
  if (created.length === 0) return;
  const configs = await mcpService.loadServerConfigs().catch(() => []);
  for (const { localName, serverName } of created) {
    const server = manifest.mcpServers.find(({ name }) => name === localName);
    const config = Array.isArray(configs) ? configs.find(({ name }) => name === serverName) : undefined;
    if (!server || !config) continue;
    const typed = typedNames(server);
    const { env, headers } = valuesOf(config);
    changes.remember({ type: 'server', id: config.name, name: localName }, {
      ...Object.fromEntries(Object.entries(config).filter(([name]) => name === 'folder' || (PROGRAM as readonly string[]).includes(name))),
      env: setByPackage(env, typed),
      headers: setByPackage(headers, typed),
    });
  }
}

/** Older versions of FLUJO turned an online app off when its key was missing. That was not the person's choice. */
const heldBackBefore = (config: MCPServerConfig, server: PackagedMcpServer, previous?: PackageInstallRecord): boolean =>
  !config.requiredValues && Boolean(previous?.summary?.servers.some((entry) => entry.localName === server.name
    && entry.disabled && entry.needsEnv?.some((name) => !savedValue(config, name))));

/**
 * Registry installs build the server config in a lower-level service that has
 * no package context. Apply the package folder immediately afterwards.
 * Fail-soft like secret re-tagging: the server itself is already installed.
 */
async function assignServerPackageFolder(serverName: string, packageFolder: string): Promise<void> {
  try {
    const saved = await mcpService.updateServerConfig(
      serverName,
      { folder: packageFolder } as Partial<MCPServerConfig>,
    );
    if (
      !Array.isArray(saved) &&
      saved &&
      'success' in saved &&
      (saved as { success?: boolean }).success === false
    ) {
      log.warn(
        `assignServerPackageFolder: failed to assign "${serverName}" to "${packageFolder}": ${(saved as { error?: string }).error ?? 'unknown error'}`,
      );
    }
  } catch (err) {
    log.warn(`assignServerPackageFolder: failed to assign "${serverName}" to "${packageFolder}"`, err);
  }
}

/**
 * Re-tag an already-installed server's secret-derived env entries as
 * `isSecret` so they are encrypted at rest. Fail-soft: a tagging failure is
 * logged but not fatal.
 */
async function tagSecretEnvKeys(
  serverName: string,
  envValues: Record<string, string>,
  secretNames: Set<string>,
): Promise<void> {
  if (secretNames.size === 0) return;
  const allConfigs = await mcpService.loadServerConfigs().catch(() => null);
  if (!Array.isArray(allConfigs)) return;
  const existing = allConfigs.find((c) => c.name === serverName);
  if (!existing) return;

  const updatedEnv: Record<string, EnvVarValue> = { ...(existing.env ?? {}) };
  let changed = false;
  for (const name of secretNames) {
    if (envValues[name] === undefined) continue;
    updatedEnv[name] = { value: envValues[name], metadata: { isSecret: true } };
    changed = true;
  }
  if (!changed) return;
  try {
    await mcpService.updateServerConfig(serverName, { env: updatedEnv } as Partial<MCPServerConfig>);
  } catch (err) {
    log.warn(`tagSecretEnvKeys: failed to re-tag secret env for "${serverName}"`, err);
  }
}

function buildRemoteServerConfig(
  server: PackagedMcpServer,
  packageFolder: string,
  env: Record<string, EnvVarValue>,
  requiredValues: string[],
  headers: Record<string, MCPHeaderValue>,
  secretEnvNames: Set<string>,
): MCPServerConfig {
  const origin = server.installOrigin;
  if (origin.sourceType !== 'remote' || !origin.url) {
    throw new Error('buildRemoteServerConfig called for a non-remote (or url-less) server');
  }
  const transport = server.transport === 'websocket' || server.transport === 'sse' || server.transport === 'streamable'
    ? server.transport
    : 'streamable';
  const base = {
    name: server.name,
    folder: packageFolder,
    disabled: false,
    source: { type: 'remote' as const },
    ...(requiredValues.length > 0 ? { requiredValues } : {}),
    rootPath: '',
    env: Object.fromEntries(
      Object.entries(env).map(([k, v]) => [
        k,
        secretEnvNames.has(k) && typeof v === 'string' ? { value: v, metadata: { isSecret: true } } : v,
      ])
    ),
    _buildCommand: '',
    _installCommand: '',
  };
  if (transport === 'websocket') {
    return { ...base, transport: 'websocket', websocketUrl: origin.url } as MCPServerConfig;
  }
  const hasHeaders = Object.keys(headers).length > 0;
  return {
    ...base,
    transport,
    serverUrl: origin.url,
    ...(hasHeaders ? { headers } : {}),
  } as MCPServerConfig;
}

/** What decides which AI answers. The name of one AI at the address of another would not work. */
const modelProgram = (model: PackagedModel): Partial<Model> => ({
  name: model.name,
  ...(model.provider ? { provider: model.provider as ModelProvider } : {}),
  ...(model.adapter ? { adapter: model.adapter as ModelAdapter } : {}),
  ...(model.baseUrl ? { baseUrl: model.baseUrl } : {}),
});
const ONE_AI: Together = {
  decide: ['name', 'provider', 'adapter', 'baseUrl'],
  follow: [
    'contextWindow', 'maxTokens', 'supportsTools', 'supportedParameters', 'inputModalities', 'outputModalities', 'visionInputCapability',
    'reasoningEffort', 'thinkingLevel', 'thinkingBudget', 'serviceTier', 'reasoningSchema', 'functionCallingSchema',
  ],
  asOne: true,
};

/** Returns the installed model's real id + name (for flow boundModel remapping), or undefined if the install failed. */
async function installModel(
  model: PackagedModel,
  id: string,
  extras: PackagedModelExtras,
  ctx: InstallCtx,
): Promise<{ id: string; name: string } | undefined> {
  const {
    packageFolder,
    secrets,
    secretProvided,
    secretRequired,
    summary,
    ledgerEntities,
    ledgerCreated,
    changes,
  } = ctx;

  // Resolve the API key: global-var binding, provided secret, or empty (a
  // missing REQUIRED secret installs the model DISABLED, i.e. keyless).
  let apiKey = '';
  let waits: Pick<InstallEntityRef, 'note' | 'needs' | 'refusal'> | undefined;
  if (model.apiKeyRef.kind === 'global') {
    apiKey = `\${global:${model.apiKeyRef.var}}`;
  } else if (model.apiKeyRef.kind === 'secret') {
    const secretName = model.apiKeyRef.secret;
    if (secretProvided(secretName)) {
      apiKey = secrets[secretName];
    } else if (secretRequired(secretName) && !needsNoKey(modelProgram(model) as Model)) {
      waits = { note: `Needs its key (${secretName}) before an agent can use it.`, needs: [secretName] };
    }
  }

  const displayName = model.displayName || model.name;
  const fields: Partial<Model> = {
    ...modelProgram(model),
    displayName,
    ...(model.description ? { description: model.description } : {}),
    ...(model.promptTemplate ? { promptTemplate: model.promptTemplate } : {}),
    ...(model.temperature ? { temperature: model.temperature } : {}),
    ...(model.reasoningEffort ? { reasoningEffort: model.reasoningEffort as Model['reasoningEffort'] } : {}),
    ...(model.thinkingLevel ? { thinkingLevel: model.thinkingLevel as Model['thinkingLevel'] } : {}),
    ...(model.thinkingBudget !== undefined ? { thinkingBudget: model.thinkingBudget } : {}),
    ...(model.serviceTier ? { serviceTier: model.serviceTier as Model['serviceTier'] } : {}),
    ...(model.reasoningSchema ? { reasoningSchema: model.reasoningSchema } : {}),
    ...(model.functionCallingSchema ? { functionCallingSchema: model.functionCallingSchema } : {}),
    ...(model.contextWindow !== undefined ? { contextWindow: model.contextWindow } : {}),
    ...(model.supportsTools !== undefined ? { supportsTools: model.supportsTools } : {}),
    ...(model.supportedParameters !== undefined ? { supportedParameters: model.supportedParameters } : {}),
    ...(model.inputModalities !== undefined ? { inputModalities: model.inputModalities } : {}),
    ...(model.outputModalities !== undefined ? { outputModalities: model.outputModalities } : {}),
    ...(model.visionInputCapability !== undefined ? { visionInputCapability: model.visionInputCapability } : {}),
    ...(model.maxTurns !== undefined ? { maxTurns: model.maxTurns } : {}),
    ...(model.maxTokens !== undefined ? { maxTokens: model.maxTokens } : {}),
    ...(model.compactionThreshold !== undefined ? { compactionThreshold: model.compactionThreshold } : {}),
    ...(model.compactionThresholdPercent !== undefined ? { compactionThresholdPercent: model.compactionThresholdPercent } : {}),
    ...extras,
    folder: packageFolder,
    ...(model.apiKeyRef.kind === 'global' ? { ApiKey: apiKey } : {}),
  };

  const models = await modelService.loadModels();
  const existing = modelHere(models, model, packageFolder, ctx.previous);

  if (existing) {
    const part = { type: 'model' as const, id: existing.id, name: existing.displayName || displayName };
    const now = changes.now(part, fields);
    const merged = takeOver(changes.before(part), now, existing, ONE_AI);
    if (!apiKey && existing.ApiKey) waits = undefined;
    const res = await modelService.updateModel({
      ...existing,
      ...resolveSecretPlaceholders(merged.settings, secrets),
      ...(model.apiKeyRef.kind === 'secret' && apiKey ? { ApiKey: apiKey } : {}),
      id: existing.id,
    } as Model);
    if (res.success) {
      changes.remember(part, now, merged);
      if (res.keyNeeded) waits ??= savedKeyStays(res.keyNeeded);
      ledgerEntities.models[displayName] = existing.id;
      const ref: InstallEntityRef = { type: 'model', name: displayName, id: existing.id };
      if (waits) summary.disabled.push({ ...ref, ...waits });
      else summary.updated.push(ref);
      return { id: existing.id, name: merged.settings.name ?? existing.name };
    }
    summary.skipped.push({ type: 'model', name: displayName, note: res.error });
    return undefined;
  }

  const res = await modelService.addModel({ ApiKey: apiKey, id, ...resolveSecretPlaceholders(fields, secrets) } as Model);
  if (res.success) {
    changes.remember({ type: 'model', id, name: displayName }, fields);
    if (res.keyNeeded) waits ??= savedKeyStays(res.keyNeeded);
    ledgerEntities.models[displayName] = id;
    ledgerCreated.models.push(id);
    const ref: InstallEntityRef = { type: 'model', name: displayName, id };
    if (waits) summary.disabled.push({ ...ref, ...waits });
    else summary.created.push(ref);
    return { id, name: model.name };
  }
  summary.skipped.push({ type: 'model', name: displayName, note: res.error });
  return undefined;
}

/** The model an update goes on with: the one of the last install, or one of the same name. */
const modelHere = (models: Model[], model: PackagedModel, packageFolder: string, previous?: PackageInstallRecord): Model | undefined =>
  models.find(({ id }) => id === previous?.entities.models[model.displayName || model.name]) ?? findPackagedModel(models, model, packageFolder);

async function installFlows(
  packageName: string,
  flows: PackagedFlow[],
  publicFlows: Array<{ id: string; name: string }>,
  identity: FlowInstallIdentity,
  modelIdMap: Record<string, { id: string; name: string }>,
  modelIds: ReadonlyMap<string, string>,
  summary: InstallSummary,
  ledgerEntities: PackageInstallRecord['entities'],
  ledgerCreated: LedgerCreated,
  changes: PackageChanges,
  previous: PackageInstallRecord | undefined,
  /** Manifest-local flow id -> requested display name (issue #407). */
  flowRenames: Record<string, string> = {},
): Promise<Record<string, string>> {
  const { idMap, existingIds, ownedCreatedIds } = identity;

  for (const [index, packagedFlow] of flows.entries()) {
    const publicFlow = publicFlows[index];
    const localId = publicFlow.id;
    const newId = idMap[localId];
    const flow = remapFlow(packagedFlow, newId, idMap, modelIdMap, modelIds);
    flow.folder = packageName;
    // Display-name-only rename: the deterministic id above is derived from the
    // manifest-local id, so renaming never breaks reinstall / uninstall.
    const part = { type: 'flow' as const, id: newId };
    const previousPackagedName = changes.before(part)?.name;
    const packagedName = typeof previousPackagedName === 'string' ? previousPackagedName : undefined;
    flow.name = effectiveName(flowRenames, localId, publicFlow.name);
    const wasPresent = existingIds.has(newId);
    const { result: res, name, savedAt, met } = await savePackagedFlow(flow, {
      isHere: wasPresent,
      lastSavedAt: changes.agentsSavedAt[newId] ?? (previous ? Date.parse(previous.installedAt) : undefined),
      newName: Object.hasOwn(flowRenames, localId) ? flow.name : undefined,
      packagedName,
    });
    if (res.success) {
      changes.remember({ ...part, name }, { name: publicFlow.name });
      ledgerEntities.flows[localId] = newId;
      if (savedAt) changes.agentsSavedAt[newId] = savedAt;
      if (met && Object.keys(met).length > 0) changes.agents.push({ id: newId, name, ...met });
      const ref: InstallEntityRef = { type: 'flow', name, id: newId };
      if (wasPresent) {
        if (ownedCreatedIds.has(newId) && !ledgerCreated.flows.includes(newId)) ledgerCreated.flows.push(newId);
        summary.updated.push(ref);
      }
      else {
        if (!ledgerCreated.flows.includes(newId)) ledgerCreated.flows.push(newId);
        summary.created.push(ref);
      }
    } else {
      summary.skipped.push({ type: 'flow', name, note: res.error });
    }
  }
  return idMap;
}

/**
 * Deep-clone a packaged flow, assign the fresh id, and remap subflow +
 * process-node model refs. `properties.boundModel` binds by model ID (see
 * flowValidation.ts) — since install always gives a model a fresh id
 * (uuidv4()) or resolves to a pre-existing one by displayName, the packaged
 * id never survives verbatim, so every bound node must be remapped here or it
 * shows up as "unbound" after install. `properties.modelName` is a cosmetic
 * display-only cache (no effect on execution/validation) — refreshed to match
 * for consistency.
 */
function remapFlow(
  packagedFlow: PackagedFlow,
  newId: string,
  idMap: Record<string, string>,
  modelIdMap: Record<string, { id: string; name: string }>,
  modelIds: ReadonlyMap<string, string>,
): Flow {
  let clone = JSON.parse(JSON.stringify(packagedFlow.flow)) as Flow & { nodes: Array<{ data?: { properties?: Record<string, unknown> } }> };
  clone.id = newId;
  // Do not carry manifest-authored timestamps; saveFlow re-stamps them.
  delete (clone as { createdAt?: number }).createdAt;
  delete (clone as { updatedAt?: number }).updatedAt;

  for (const node of clone.nodes ?? []) {
    const props = node?.data?.properties;
    if (!props) continue;
    if (typeof props.subflowId === 'string' && idMap[props.subflowId]) {
      props.subflowId = idMap[props.subflowId];
    }
    if (Array.isArray(props.parallelSubflowIds)) {
      props.parallelSubflowIds = props.parallelSubflowIds.map((id: unknown) =>
        typeof id === 'string' && idMap[id] ? idMap[id] : id,
      );
    }
  }
  clone = remapFlowModelBindings(clone, modelIdMap).flow;
  return clone.allowedModels
    ? { ...clone, allowedModels: [...new Set(clone.allowedModels.flatMap((id) => modelIds.get(id) ?? []))] }
    : clone;
}

/** An automation the new version no longer has must not go on by itself. It stays, turned off, until the package goes. */
async function turnOffDroppedAutomations(
  manifest: FlujoPackage,
  previous: PackageInstallRecord | undefined,
  summary: InstallSummary,
): Promise<Array<{ name: string; id: string }>> {
  const present = new Set((manifest.plannedExecutions ?? []).map((pe) => deterministicExecutionId(manifest.name, pe.name)));
  const scheduler = getSchedulerService();
  const turnedOff: Array<{ name: string; id: string }> = [];
  for (const id of previous ? plannedExecutionIdsRemovedByUninstall(previous) : []) {
    const dropped = present.has(id) ? null : await scheduler.get(id);
    if (!dropped?.enabled || isPersonaControlledPlannedExecution(dropped)) continue;
    const { execution } = await scheduler.update(id, { enabled: false });
    if (!execution) continue;
    turnedOff.push({ name: dropped.name, id });
    summary.disabled.push({ type: 'plannedExecution', name: dropped.name, id, note: 'Turned off: this version of the package no longer has it.' });
  }
  return turnedOff;
}

async function installPlannedExecution(
  pe: PackagedPlannedExecution,
  packageName: string,
  secrets: Record<string, string>,
  summary: InstallSummary,
  ledgerEntities: PackageInstallRecord['entities'],
  ledgerCreated: LedgerCreated,
  changes: PackageChanges,
  /** Manifest execution name -> requested display name (issue #407). */
  executionRenames: Record<string, string> = {},
): Promise<void> {
  const scheduler = getSchedulerService();
  // The deterministic id stays derived from the ORIGINAL manifest name so a
  // renamed execution still updates in place on re-install and is still found
  // by uninstall. Only the display name changes.
  const id = deterministicExecutionId(packageName, pe.name);
  const displayName = effectiveName(executionRenames, pe.name, pe.name);

  // Re-check at the mutation boundary to close a concurrent retarget between
  // the all-or-none orchestrator preflight and this create/update.
  const existing = await scheduler.get(id);
  if (isPersonaControlledPlannedExecution(existing)) {
    const error = 'Package install conflicts with a protected workspace execution.';
    summary.ok = false;
    summary.errors.push(error);
    summary.skipped.push({ type: 'plannedExecution', name: displayName, id, note: error });
    return;
  }

  // Strip manifest-local id/timestamps; a new one starts off, an update keeps what the person chose.
  const { id: _localId, enabled: _on, createdAt: _c, updatedAt: _u, ...rest } = pe as Record<string, unknown> & { id: string };
  const part = { type: 'plannedExecution' as const, id, name: displayName };
  const packaged: Settings = { ...rest, folder: packageName };

  const created = await scheduler.create({
    ...resolveSecretPlaceholders(packaged, secrets), id, name: displayName, enabled: false,
  } as Parameters<typeof scheduler.create>[0]);
  if (created.execution) {
    changes.remember(part, packaged);
    ledgerEntities.plannedExecutions.push(id);
    ledgerCreated.plannedExecutions.push(id);
    summary.created.push({ type: 'plannedExecution', name: displayName, id });
    summary.disabled.push({ type: 'plannedExecution', name: displayName, id });
    return;
  }

  if (created.conflict) {
    // Idempotent re-install: update the existing execution in place.
    const isRenamedNow = Object.hasOwn(executionRenames, pe.name);
    const now = changes.now(part, packaged);
    const merged = takeOver(existing ? changes.before(part) : undefined, now, { ...existing, ...(isRenamedNow ? { name: pe.name } : {}) });
    const patch = {
      ...resolveSecretPlaceholders(merged.settings, secrets),
      ...(isRenamedNow ? { name: displayName } : {}),
      enabled: existing?.enabled ?? false,
    };
    const updated = await scheduler.update(id, patch);
    if (updated.execution) {
      changes.remember({ ...part, name: isRenamedNow ? displayName : existing?.name ?? displayName }, now, merged);
      ledgerEntities.plannedExecutions.push(id);
      summary.updated.push({ type: 'plannedExecution', name: displayName, id });
      if (!existing?.enabled) {
        summary.disabled.push({ type: 'plannedExecution', name: displayName, id });
      }
    } else {
      summary.skipped.push({ type: 'plannedExecution', name: displayName, note: updated.error });
    }
    return;
  }

  summary.skipped.push({ type: 'plannedExecution', name: displayName, note: created.error });
}
