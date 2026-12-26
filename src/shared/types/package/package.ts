/**
 * FLUJO package manifest format — `FlujoPackage` v1 (issue #192).
 *
 * The canonical, capability-bundling manifest: MCP servers (by reference),
 * models (configuration only), flows (full ReactFlow JSON) and planned
 * executions, plus the secrets those entities need. DATA ONLY — it never
 * carries executable scripts, server files, API keys, tokens, or `encrypted:`
 * blobs. Every other Packages issue (wizard, secret derivation, registry API,
 * install flow) builds on these types.
 *
 * TS interfaces are hand-written here (referencing the live `Flow` /
 * `PlannedExecution` shapes for good editor types); the runtime validator lives
 * in `package.schema.ts` and is intentionally looser on the deeply-nested
 * ReactFlow bits (passthrough), mirroring the repo's existing manifest pattern.
 */
import type { Flow } from '../flow/flow';
import type { PlannedExecution, TriggerConfig, WebhookTriggerConfig } from '../plannedExecution/plannedExecution';
import type {
  PersonaAutonomyLevel,
  PersonaInterruptionPolicy,
  PersonaPresentation,
  RoleBehaviorSlot,
  RoleDefinition,
  RoleVersion,
} from '../enduringAgent/enduringAgent';
import type { PackagedModelExtras } from './fileFields';
import type { PackageSecret } from './secrets';
import type {
  EnvDeclaration,
  HeaderDeclaration,
  McpArgTemplate,
  McpInstallOrigin,
} from './installOrigin';

/**
 * How a packaged model's API key is supplied at install time. The real key is
 * NEVER serialized:
 * - `secret`: comes from a declared `secrets[]` entry.
 * - `global`: bound to a host `${global:VAR}` variable.
 * - `none`: the model needs no key (e.g. a local endpoint).
 */
export type PackageApiKeyRef =
  | { kind: 'secret'; secret: string }
  | { kind: 'global'; var: string }
  | { kind: 'none' };

/**
 * A model packaged as configuration only: the live `Model` shape MINUS
 * `ApiKey`, plus an explicit `apiKeyRef`. The serializer strips `ApiKey` and
 * refuses to emit any `encrypted:` value.
 */
export interface PackagedModel {
  id: string;
  name: string;
  displayName?: string;
  description?: string;
  baseUrl?: string;
  provider?: string;
  adapter?: string;
  promptTemplate?: string;
  reasoningSchema?: string;
  temperature?: string;
  reasoningEffort?: string;
  reasoningEffortOptions?: string[];
  reasoningEffortWire?: 'reasoning_effort' | 'chat_template_kwargs' | 'both';
  thinkingLevel?: string;
  thinkingBudget?: number;
  serviceTier?: string;
  functionCallingSchema?: string;
  contextWindow?: number;
  supportsTools?: boolean;
  supportedParameters?: string[];
  inputModalities?: string[];
  outputModalities?: string[];
  visionInputCapability?: 'supported' | 'unsupported' | 'unknown';
  maxTurns?: number;
  maxTokens?: number;
  compactionThreshold?: number;
  compactionThresholdPercent?: number;
  folder?: string;
  favorite?: boolean;
  apiKeyRef: PackageApiKeyRef;
}

/** Transport of a packaged MCP server (mirrors the live union's discriminant). */
export type PackagedMcpTransport = 'stdio' | 'sse' | 'streamable' | 'websocket';

/**
 * A packaged MCP server, by reference only. No runtime `command`, raw `args`,
 * `rootPath`, `serverUrl`, OAuth secrets, or server files. A GitHub origin may
 * retain the reviewed install/build recipe needed to reproduce the install;
 * env/header declarations contain names only, and argument templates are
 * narrowly scoped to portable global references.
 */
export interface PackagedMcpServer {
  name: string;
  transport: PackagedMcpTransport;
  disabled?: boolean;
  folder?: string;
  installOrigin: McpInstallOrigin;
  envDeclarations: EnvDeclaration[];
  headerDeclarations?: HeaderDeclaration[];
  argTemplates?: McpArgTemplate[];
}

/**
 * Package-internal references discovered inside a flow's nodes
 * (`node.data.properties`), recorded so the installer can remap them to fresh
 * uuids (as a proper restore should). This issue only declares/validates the
 * shape; actual remapping belongs to the install issue.
 */
export interface PackagedFlowReferences {
  /** Subflow node `flowId`s that must resolve to another packaged flow. */
  flowIds?: string[];
  /** Model ids referenced by process/mcp nodes. */
  modelIds?: string[];
  /** MCP server names referenced by mcp nodes. */
  mcpServerNames?: string[];
}

/** A flow carried in full ReactFlow JSON, with its extracted references. */
export interface PackagedFlow {
  flow: Flow;
  references?: PackagedFlowReferences;
}

/**
 * A host-level global variable required by packaged content. Values are never
 * exported; the installer asks for them and persists them in Global Variables.
 */
export interface PackageGlobal {
  name: string;
  description?: string;
  required: boolean;
  isSecret?: boolean;
}

/**
 * A packaged trigger: the live `TriggerConfig` union, except the webhook
 * variant's per-instance secret `token` is excluded (optional) — the serializer
 * omits it.
 */
export type PackagedTrigger =
  | Exclude<TriggerConfig, WebhookTriggerConfig>
  | (Omit<WebhookTriggerConfig, 'token'> & { token?: string });

/**
 * A packaged planned execution: the full `PlannedExecution` config with
 * `flowId` expressed as a package-internal flow reference and the webhook token
 * (and similar per-instance state) excluded.
 */
export type PackagedPlannedExecution = Omit<
  PlannedExecution,
  'trigger' | 'personaId' | 'behaviorSlotKey' | 'createdAt' | 'updatedAt'
> & {
  trigger: PackagedTrigger;
  /** Kept when exported and optional on import; an installed execution gets fresh timestamps. */
  createdAt?: string;
  updatedAt?: string;
};

/** A reusable, unbound Behavior template. Flow-authored tool authority is preserved verbatim. */
export interface PackagedBehaviorTemplate extends RoleBehaviorSlot {
  id: string;
}

/** A reusable Role blueprint with its immutable Behavior templates embedded in each version. */
export interface PackagedRoleTemplate {
  definition: RoleDefinition;
  versions: RoleVersion[];
}

/**
 * Reusable Persona configuration only. Living identity and private state are
 * deliberately absent: no Persona id, memory, activity, account, grant,
 * conversation, mailbox, lease, credential, or workspace binding may appear.
 */
export interface PackagedPersonaTemplate {
  name: string;
  roleVersionId: string;
  mission?: string;
  presentation?: PersonaPresentation;
  autonomyLevel: PersonaAutonomyLevel;
  interruptionPolicy: PersonaInterruptionPolicy;
}

/**
 * The FLUJO package manifest, v1. A single JSON document (the registry stores
 * it as a blob), validated by the shared `flujoPackageSchema`.
 */
export interface FlujoPackage {
  /** Literal `1`; guarded by `PACKAGE_SCHEMA_VERSION`. */
  schemaVersion: 1;
  /** Package identity (uuid/slug), distinct from any packaged entity id. */
  id: string;
  name: string;
  description?: string;
  /** Semantic version of the package. */
  version: string;
  author?: string;
  publisher?: string;
  tags?: string[];
  /** Legacy v1 form retained so previously published packages keep installing. */
  requiredGlobals?: string[];
  /** Install-time global-variable declarations (names/metadata only). */
  globals?: PackageGlobal[];
  secrets: PackageSecret[];
  models: PackagedModel[];
  /** Settings of the models, by model id, that a FLUJO from before them passes over. The ids in them are those of `models`. */
  modelExtras?: Record<string, PackagedModelExtras>;
  mcpServers: PackagedMcpServer[];
  flows: PackagedFlow[];
  plannedExecutions: PackagedPlannedExecution[];
  /** Optional additive Phase 8 fields; legacy Flow-only v1 packages remain valid. */
  roleTemplates?: PackagedRoleTemplate[];
  behaviorTemplates?: PackagedBehaviorTemplate[];
  personaTemplates?: PackagedPersonaTemplate[];
}
