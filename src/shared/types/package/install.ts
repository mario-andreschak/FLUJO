/** Shared package install DTOs. Types only; backend operations remain with their services. */
import type { FlujoPackage, PackagedMcpTransport } from './package';
import type { Refusal } from '@/shared/refusal';
import type { PackageReadProblem } from './package.read';
import type { McpSourceType } from './installOrigin';

export type PackageEntityType = 'server' | 'model' | 'flow' | 'plannedExecution';

export interface InstallEntityRef {
  type: PackageEntityType;
  /** Human-readable name (server name / displayName / flow name / execution name). */
  name: string;
  /** The id the entity was persisted under, when applicable. */
  id?: string;
  /** Why an entity was skipped or left disabled, in words for other programs. */
  note?: string;
  /** The same as a code of `problemCodes.ts`, where a person can do something about it. */
  refusal?: Refusal;
  /** The keys it waits for. */
  needs?: string[];
}

/** Where a setting stands: its name, and the names or numbers inside it, such as `['trigger', 'cron']`. */
export type SettingPath = [name: string, ...inner: string[]];

/** What the person had set and an update left as it is, although the package now says something else. */
export interface KeptSettings {
  type: Exclude<PackageEntityType, 'flow'>;
  id: string;
  name: string;
  /** Changed by the person and by the package. */
  changed: SettingPath[];
  /** Nobody knows whether the person changed these, because an older FLUJO installed the package. */
  unknown: SettingPath[];
  /** Where those of the package send its values, when that is another address. */
  address?: string;
  /** False when only a new update can bring them, because they hold a key the person types. */
  canTake: boolean;
}

/** An agent in which the person and the new version of its package changed the same. */
export interface KeptAgent {
  id: string;
  name: string;
  /** What the person has there stays. */
  isBoth?: boolean;
  /** Both connected the steps in a new way, so it is the agent of the package now. */
  isRebuilt?: boolean;
  /** The names of steps the person had changed and the package no longer has. */
  goneSteps?: string[];
}

export interface InstallServerResult {
  localName: string;
  source: string;
  installed: boolean;
  serverName?: string;
  alreadyExisted?: boolean;
  /** An update installed the app anew. */
  replaced?: boolean;
  /** An update could not install the app anew, so the installed one stays; `error` says why. */
  keptOld?: boolean;
  disabled?: boolean;
  needsEnv?: string[];
  error?: string;
}

// ---------------------------------------------------------------------------
// Inspection contract (issue #407)
//
// The install wizard needs to SHOW a package before touching the host: which
// apps/MCP servers it carries, where they come from, what they need, which
// flows and triggers it contains, and which secrets/globals feed what. These
// types are ADDITIVE — every pre-existing `InstallPreview` / `InstallSummary`
// field is preserved for older clients.
//
// Secrets posture: inspection data is derived from the PUBLIC manifest only.
// Declaration NAMES and reference NAMES are exposed; submitted secret VALUES
// never are.
// ---------------------------------------------------------------------------

/** Where a single env/header declaration of a packaged server gets its value. */
export type PackageDeclarationSource = 'secret' | 'global' | 'template' | 'environment';

export interface PackageDeclarationInfo {
  /** The env var / header name the server reads. */
  name: string;
  /** The package marked this value as sensitive (masked, encrypted at rest). */
  isSecret: boolean;
  source: PackageDeclarationSource;
  /** Manifest secret this declaration binds to (`source: 'secret'`). */
  secretRef?: string;
  /** Host global this declaration binds to (`source: 'global'`). */
  globalVar?: string;
  /** True when the bound manifest secret is declared required. */
  required: boolean;
  /** True when a value for the bound secret was supplied with this request. */
  provided: boolean;
}

/** Everything the wizard shows about one packaged app / MCP server. */
export interface PackageServerInfo {
  localName: string;
  transport: PackagedMcpTransport;
  sourceType: McpSourceType;
  /** Same compact `type:ref` string the legacy preview/result uses. */
  source: string;
  /** Safe, absolute http(s) link to the repository / registry entry, if any. */
  link?: string;
  ref?: string;
  gitRef?: string;
  subdirectory?: string;
  installCommand?: string;
  buildCommand?: string;
  url?: string;
  /** The package ships this server disabled. */
  disabled: boolean;
  folder?: string;
  /** Positional argument templates the origin declares (no secret values). */
  argTemplates: Array<{ index: number; value: string }>;
  env: PackageDeclarationInfo[];
  headers: PackageDeclarationInfo[];
  /** Env/header names whose REQUIRED secret has no value yet. */
  requiredEnvMissing: string[];
}

/** A packaged flow, including a read-only graph payload for browsing. */
export interface PackageFlowInfo {
  /** Manifest-local flow id (stable rename key). */
  localId: string;
  name: string;
  /** Display name after the requested bulk rename (equals `name` by default). */
  effectiveName: string;
  nodeCount: number;
  edgeCount: number;
  /** Textual fallback for screen readers and unrenderable graphs. */
  nodeSummary: Array<{ id: string; type: string; label: string }>;
  /** Raw, non-executing ReactFlow payload. Null when the graph is malformed. */
  graph: { nodes: unknown[]; edges: unknown[] } | null;
  /** Why `graph` is null. */
  graphError?: string;
  references?: { flowIds?: string[]; modelIds?: string[]; mcpServerNames?: string[] };
}

/** A packaged planned execution + its trigger, described without secrets. */
export interface PackageTriggerInfo {
  /** Manifest execution name (stable rename key AND deterministic-id source). */
  key: string;
  name: string;
  effectiveName: string;
  triggerType: string;
  /** Manifest-local flow id this execution runs. */
  flowLocalId: string;
  flowName?: string;
  /** The AI that does the work when no agent does. */
  modelName?: string;
  /** Planned executions are always installed disabled for review. */
  enabledAfterInstall: false;
  /** Safe key/value trigger configuration (tokens and secrets excluded). */
  details: Array<{ label: string; value: string }>;
}

/** What in the package gets a value, and where it sends or keeps it. */
export interface PackageValueUse {
  type: PackageEntityType;
  name: string;
  /** The addresses the value goes to, when the package names them. */
  addresses?: string[];
  /** An app that runs on this computer. */
  runsHere?: boolean;
}

export interface PackageSecretInfo {
  key: string;
  description?: string;
  required: boolean;
  provided: boolean;
  /** Entities that stop working (or install disabled) without this secret. */
  usedBy: PackageValueUse[];
}

export interface PackageGlobalInfo {
  name: string;
  description?: string;
  required: boolean;
  isSecret: boolean;
  /** True when this host already has the global set in Settings. */
  present: boolean;
  usedBy: PackageValueUse[];
}

export interface PackageIdentityInfo {
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  publisher?: string;
  tags: string[];
}

/** One ordered, user-visible installation step. */
export type InstallStepStatus =
  | 'ok'
  | 'created'
  | 'updated'
  | 'adopted'
  | 'skipped'
  | 'disabled'
  /** Installed, and waiting for a key or setting. */
  | 'needs-key'
  | 'failed';

export type InstallStepPhase =
  | 'manifest'
  | 'server'
  | 'model'
  | 'flow'
  | 'plannedExecution';

export interface InstallStep {
  /** 1-based position in the real execution order. */
  order: number;
  phase: InstallStepPhase;
  entityType?: PackageEntityType;
  name: string;
  status: InstallStepStatus;
  /** Persisted id / server name, when the step produced one. */
  id?: string;
  /** The keys or settings an app or an AI waits for (`status: 'needs-key'`). */
  needs?: string[];
  /** What an update did here: it could not install the app anew, or it turned off an automation the new version dropped. Or the address of an app leads nowhere, an AI answers only where the package was made, or an app is off in the package. */
  note?: 'app-is-off' | 'old-app-stays' | 'automation-off' | 'address-gone' | 'only-there';
  /** Sanitized reason — always present for skipped/disabled/failed steps. */
  detail?: string;
  refusal?: Refusal;
}

export interface InstallPreview {
  servers: Array<{
    localName: string;
    source: string;
    requiredEnvMissing: string[];
    installCommand?: string;
    buildCommand?: string;
  }>;
  models: Array<{ id: string; displayName: string; apiKeyFrom?: string; missingRequiredSecret?: boolean; /** It answers only where the package was made. */ onlyThere?: true }>;
  installedModels: Array<{ id: string; displayName: string; name: string }>;
  /** What to use for the package's models unless the person chooses otherwise: an installed model, or '' for its own. */
  modelMappings?: Record<string, string>;
  flows: Array<{ name: string }>;
  plannedExecutions: Array<{ name: string }>;
  secrets: Array<{ key: string; label?: string; required: boolean; provided: boolean }>;
  /** Host-global declarations whose values may be collected before install. */
  globals: NonNullable<FlujoPackage['globals']>;
  /**
   * `${global:VAR}` names this package expects the host to already have set
   * (in Settings), that are NOT currently set. Unlike `secrets[]` these are
   * host-level config, not something install can collect a value for — the
   * consent screen surfaces them so the user knows to set them afterwards.
   */
  missingGlobals: string[];

  /** The version that is here already, and that this package takes the place of. */
  installedVersion?: string;
  /** Apps the agents use that are neither in the package nor here. */
  missingApps?: string[];
  /** Settings of a newer FLUJO that this one does not know. */
  leftOut?: Array<{ of: string; setting: string }>;

  // --- issue #407 inspection data (additive; always present on new servers) ---
  /** Package identity/description metadata for the wizard header. */
  info?: PackageIdentityInfo;
  /** Full per-server metadata (superset of `servers[]`). */
  serverDetails?: PackageServerInfo[];
  /** Packaged flows with read-only graph payloads. */
  flowDetails?: PackageFlowInfo[];
  /** Packaged planned executions / triggers. */
  triggerDetails?: PackageTriggerInfo[];
  /** Declared secrets plus which entities depend on them. */
  secretDetails?: PackageSecretInfo[];
  /** Declared host globals plus which entities depend on them. */
  globalDetails?: PackageGlobalInfo[];
  /** Errors produced by validating the requested bulk-rename map. */
  renameErrors?: string[];
}

export interface InstallSummary {
  ok: boolean;
  dryRun: boolean;
  package?: { name: string; version: string; publisher?: string };
  /** Present on a dry-run (consent preview). */
  preview?: InstallPreview;
  /**
   * Present on a dry-run: a fingerprint of the exact package the person
   * reviewed. Sending it back with the install makes the install refuse a
   * package whose commands or contents changed after the review.
   */
  reviewDigest?: string;
  created: InstallEntityRef[];
  updated: InstallEntityRef[];
  skipped: InstallEntityRef[];
  /** Entities installed but left disabled (missing required secret). */
  disabled: InstallEntityRef[];
  servers: InstallServerResult[];
  errors: string[];
  /** Why the package cannot be read. */
  problem?: PackageReadProblem;
  /** What stayed as the person had it. */
  kept?: KeptSettings[];
  agents?: KeptAgent[];
  /** `requiredGlobals` names that are still unset on this host after install. */
  missingGlobals: string[];
  /**
   * Ordered per-entity outcome of the real install (issue #407), in the exact
   * order the orchestrator executed them. Every packaged entity appears here
   * exactly once with a terminal status and — when not successful — a safe
   * reason, so the wizard can show partial success honestly.
   */
  steps?: InstallStep[];
}
