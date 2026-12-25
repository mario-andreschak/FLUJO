import type { ChatAttachmentSettings } from '@/shared/chatAttachments/limits';
import type { McpFolderAccess } from '@/shared/config/mcpFolderAccess';

/**
 * Enum for storage keys used in the application
 */
export enum StorageKey {
  MODELS = 'models',
  /** Avatar presentation preference; execution remains in the existing runtimes. */
  AVATAR_WORLD = 'avatar_world',
  /** The saved OpenRouter model whose connection the World voice uses. */
  AVATAR_VOICE = 'avatar_voice',
  FLOWS = 'flows',
  TICKETS = 'tickets',
  /** Starts of automations that still have to run, one file each. */
  SCHEDULER_STARTS = 'scheduler-starts',
  /** Deleted things that can still be brought back, one file each. */
  TRASH = 'trash',
  CHAT_HISTORY = 'history',
  THEME = 'theme',
  // Visual generation is stored separately from light/dark for backwards
  // compatibility with every existing theme preference.
  THEME_STYLE = 'theme_style',
  // The Modern theme's animated landscape is an independent, default-on
  // appearance preference rather than a feature switch.
  LIVING_WORLD_ENABLED = 'living_world_enabled',
  ENCRYPTION_KEY = 'encryption_key',
  MCP_SERVERS = 'mcp_servers',
  GLOBAL_ENV_VARS = 'global_env_vars',
  CURRENT_CONVERSATION_ID = 'current_conversation_id',
  SELECTED_FLOW_ID = 'selected_flow_id',
  LAST_PICKED_FLOW_ID = 'last_picked_flow_id',
  SPEECH_SETTINGS = 'speech_settings',
  SPOTLIGHT_SERVERS = 'spotlight_servers',
  PLANNED_EXECUTIONS = 'planned_executions',
  MCP_AUTO_INSTALL_SETTINGS = 'mcp_auto_install_settings',
  MCP_QUALITY_SETTINGS = 'mcp_quality_settings',
  /** Which agents may use the browser and see the screen of this computer. */
  AGENT_PERMISSIONS = 'agent_permissions',
  /** What people allowed for good, and how often this computer asks at least. */
  TOOL_PERMISSIONS = 'tool_permissions',
  /** Skills a person allowed in a chat. */
  MCP_SKILL_APPROVALS = 'mcp_skill_approvals',
  /** Per-app decisions used while the optional click-to-display policy is enabled. */
  MCP_APP_CONSENT = 'mcp_app_consent',
  RUN_RESOURCE_SETTINGS = 'run_resource_settings',
  MEMORY_SETTINGS = 'memory_settings',
  SUBFLOW_TASK_SETTINGS = 'subflow_task_settings',
  /** How many runs, live views and helpers FLUJO handles at once (#1706); empty = grows with the machine. */
  AGENT_CAPACITY_SETTINGS = 'agent_capacity_settings',
  /** When this computer is kept from falling asleep; it belongs to the computer, so it is never copied to another one. */
  KEEP_AWAKE = 'keep_awake',
  // Bounds for the remote MCP Tasks lifecycle (issue #404): poll interval
  // clamps, requested TTL, retention and poll-concurrency limits. No secrets.
  MCP_REMOTE_TASK_SETTINGS = 'mcp_remote_task_settings',
  KV_STORE_SETTINGS = 'kv_store_settings',
  PENDING_APPROVALS = 'pending_approvals',
  /** Human steps that wait or recently finished: ids, titles and times only (#1095). */
  HUMAN_TASKS = 'human_tasks',
  // Legacy per-internal-server overrides retained only as migration input.
  MCP_INTERNAL_OVERRIDES = 'mcp_internal_overrides',
  // Durable marker for the one-time migration of shipped internal MCP servers
  // into ordinary MCP_SERVERS records (issue #346).
  MCP_INTERNAL_SERVERS_MIGRATION_V1 = 'mcp_internal_servers_migration_v1',
  // Adds immutable package ids/capabilities to shipped records without claiming
  // a user-defined configuration that happens to reuse a former built-in name.
  MCP_INTERNAL_CAPABILITIES_MIGRATION_V2 = 'mcp_internal_capabilities_migration_v2',
  // Seeds the browser package for installations whose original built-in migration
  // completed before the browser server shipped (issue #334).
  MCP_INTERNAL_BROWSER_MIGRATION_V3 = 'mcp_internal_browser_migration_v3',
  // Converts previously provisioned package records to normal stdio launch fields
  // and removes the legacy internal-package metadata (issue #347).
  MCP_SHIPPED_SERVERS_MIGRATION_V4 = 'mcp_shipped_servers_migration_v4',
  // Backfills the absolute package root omitted from earlier shipped-server records.
  MCP_SHIPPED_SERVER_ROOTS_MIGRATION_V5 = 'mcp_shipped_server_roots_migration_v5',
  // Repairs browser records created under the former @flujo-ai package id and
  // clears stale process-status fields that could preserve a duplicated path.
  MCP_SHIPPED_BROWSER_REPAIR_MIGRATION_V6 = 'mcp_shipped_browser_repair_migration_v6',
  // Repairs FLUJO control-server records created under the former @flujo-ai
  // package id so they launch the current installation instead of a stale
  // workspace-local package copy.
  MCP_SHIPPED_FLUJO_REPAIR_MIGRATION_V7 = 'mcp_shipped_flujo_repair_migration_v7',
  // Repairs Bash records that still launch a copied workspace package instead
  // of the version shipped with the current FLUJO installation.
  MCP_SHIPPED_BASH_REPAIR_MIGRATION_V8 = 'mcp_shipped_bash_repair_migration_v8',
  // Package installs ledger (issue #198): last install summary + the ids of the
  // entities each installed package created, so re-installs are idempotent and
  // the status endpoint can report the last outcome. Never stores secret values.
  PACKAGE_INSTALLS = 'package_installs',
  // Package-registry account (issue #197): encrypted JWT/refresh tokens plus
  // masked account metadata (publisher handle, email, confirmation state) for
  // publishing to the hosted package registry. Tokens are stored with the same
  // at-rest posture as model API keys and are NEVER rendered to the browser.
  REGISTRY_ACCOUNT = 'registry_account',
  /** The outside agents (A2A) the person connected, by id. */
  A2A_AGENTS = 'a2a_agents',
  // Package-registry settings (issue #197): user-configured registry base URL
  // (blank => use the built-in production default). No secrets.
  REGISTRY_SETTINGS = 'registry_settings',
  // Anonymous daily-activity delivery state. Contains only UTC dates and the
  // current day's rotating random id; never a permanent installation id.
  TELEMETRY_STATE = 'telemetry_state',
  /** Workspace-scoped retention policy for derived filesystem snapshots (#414). */
  SNAPSHOT_RETENTION_POLICY = 'snapshot_retention_policy',
  /** Memory embeddings sidecar collection (issue #451), keyed by safe Persona id. */
  MEMORY_EMBEDDINGS = 'memory_embeddings',
  /** Persona history cleanup rollout: measuring or cleaning up, and why (#481). */
  PERSONA_RUNTIME_RETENTION_STATE = 'persona_runtime_retention_state',
  /** Persona history cleanup: what the last run left aside, read once per run (#1678). */
  PERSONA_RUNTIME_RETENTION_SET_ASIDE = 'persona_runtime_retention_set_aside',
  /** FACTORY fleets for the page Machines (#1817): address, encrypted viewer and control tokens. */
  FACTORY_FLEETS = 'factory_fleets',
  /** Subscriptions FLUJO already added a model for on its own, so a deleted one never comes back (#1740). */
  SUBSCRIPTION_AUTO_SETUP = 'subscription_auto_setup'
}

/** The settings files that hold keys and sign-ins: moved, backed up and locked together. */
export const CREDENTIAL_STORES = [
  StorageKey.MODELS, StorageKey.MCP_SERVERS, StorageKey.GLOBAL_ENV_VARS, StorageKey.REGISTRY_ACCOUNT, StorageKey.A2A_AGENTS,
] as const;

export const StorageKeys = {
  MODELS: StorageKey.MODELS,
  FLOWS: StorageKey.FLOWS,
  SCHEDULER_STARTS: StorageKey.SCHEDULER_STARTS,
  TRASH: StorageKey.TRASH,
  CHAT_HISTORY: StorageKey.CHAT_HISTORY,
  THEME: StorageKey.THEME,
  THEME_STYLE: StorageKey.THEME_STYLE,
  LIVING_WORLD_ENABLED: StorageKey.LIVING_WORLD_ENABLED,
  ENCRYPTION_KEY: StorageKey.ENCRYPTION_KEY,
  MCP_SERVERS: StorageKey.MCP_SERVERS,
  GLOBAL_ENV_VARS: StorageKey.GLOBAL_ENV_VARS,
  CURRENT_CONVERSATION_ID: StorageKey.CURRENT_CONVERSATION_ID,
  SELECTED_FLOW_ID: StorageKey.SELECTED_FLOW_ID,
  LAST_PICKED_FLOW_ID: StorageKey.LAST_PICKED_FLOW_ID,
  SPEECH_SETTINGS: StorageKey.SPEECH_SETTINGS,
  SPOTLIGHT_SERVERS: StorageKey.SPOTLIGHT_SERVERS,
  PLANNED_EXECUTIONS: StorageKey.PLANNED_EXECUTIONS,
  MCP_AUTO_INSTALL_SETTINGS: StorageKey.MCP_AUTO_INSTALL_SETTINGS,
  MCP_QUALITY_SETTINGS: StorageKey.MCP_QUALITY_SETTINGS,
  MCP_APP_CONSENT: StorageKey.MCP_APP_CONSENT,
  RUN_RESOURCE_SETTINGS: StorageKey.RUN_RESOURCE_SETTINGS,
  MEMORY_SETTINGS: StorageKey.MEMORY_SETTINGS,
  SUBFLOW_TASK_SETTINGS: StorageKey.SUBFLOW_TASK_SETTINGS,
  AGENT_CAPACITY_SETTINGS: StorageKey.AGENT_CAPACITY_SETTINGS,
  KEEP_AWAKE: StorageKey.KEEP_AWAKE,
  MCP_REMOTE_TASK_SETTINGS: StorageKey.MCP_REMOTE_TASK_SETTINGS,
  KV_STORE_SETTINGS: StorageKey.KV_STORE_SETTINGS,
  PENDING_APPROVALS: StorageKey.PENDING_APPROVALS,
  HUMAN_TASKS: StorageKey.HUMAN_TASKS,
  MCP_INTERNAL_OVERRIDES: StorageKey.MCP_INTERNAL_OVERRIDES,
  MCP_INTERNAL_SERVERS_MIGRATION_V1: StorageKey.MCP_INTERNAL_SERVERS_MIGRATION_V1,
  MCP_INTERNAL_CAPABILITIES_MIGRATION_V2: StorageKey.MCP_INTERNAL_CAPABILITIES_MIGRATION_V2,
  MCP_INTERNAL_BROWSER_MIGRATION_V3: StorageKey.MCP_INTERNAL_BROWSER_MIGRATION_V3,
  MCP_SHIPPED_SERVERS_MIGRATION_V4: StorageKey.MCP_SHIPPED_SERVERS_MIGRATION_V4,
  MCP_SHIPPED_SERVER_ROOTS_MIGRATION_V5: StorageKey.MCP_SHIPPED_SERVER_ROOTS_MIGRATION_V5,
  MCP_SHIPPED_BROWSER_REPAIR_MIGRATION_V6: StorageKey.MCP_SHIPPED_BROWSER_REPAIR_MIGRATION_V6,
  MCP_SHIPPED_FLUJO_REPAIR_MIGRATION_V7: StorageKey.MCP_SHIPPED_FLUJO_REPAIR_MIGRATION_V7,
  MCP_SHIPPED_BASH_REPAIR_MIGRATION_V8: StorageKey.MCP_SHIPPED_BASH_REPAIR_MIGRATION_V8,
  PACKAGE_INSTALLS: StorageKey.PACKAGE_INSTALLS,
  REGISTRY_ACCOUNT: StorageKey.REGISTRY_ACCOUNT,
  A2A_AGENTS: StorageKey.A2A_AGENTS,
  REGISTRY_SETTINGS: StorageKey.REGISTRY_SETTINGS,
  TELEMETRY_STATE: StorageKey.TELEMETRY_STATE,
  SNAPSHOT_RETENTION_POLICY: StorageKey.SNAPSHOT_RETENTION_POLICY,
  MEMORY_EMBEDDINGS: StorageKey.MEMORY_EMBEDDINGS,
  PERSONA_RUNTIME_RETENTION_STATE: StorageKey.PERSONA_RUNTIME_RETENTION_STATE,
  PERSONA_RUNTIME_RETENTION_SET_ASIDE: StorageKey.PERSONA_RUNTIME_RETENTION_SET_ASIDE,
  FACTORY_FLEETS: StorageKey.FACTORY_FLEETS,
  SUBSCRIPTION_AUTO_SETUP: StorageKey.SUBSCRIPTION_AUTO_SETUP,
} as const;

/**
 * Speech recognition settings interface
 */
export interface SpeechSettings {
  enabled: boolean;
  language?: string;
  /**
   * ID of an existing OpenAI-format model used for prerecorded audio.
   * The model's endpoint and encrypted credentials remain in the model store.
   */
  transcriptionModelId?: string;
}

/**
 * Stable identifiers for the individually dismissible dashboard cards. These
 * never depend on translated titles or array positions so persisted state stays
 * valid across copy and layout changes.
 */
export type DashboardCardId = 'ai' | 'assistant' | 'talk' | 'connectedApps';

/** Canonical order used when persisting dismissed dashboard cards. */
export const DASHBOARD_CARD_IDS: readonly DashboardCardId[] = ['ai', 'assistant', 'talk', 'connectedApps'];

/**
 * Cards covered by the removed collective "hide completed setup steps" toggle.
 * The legacy flag never hid the connected-apps notice, so it must not be
 * migrated as if it did.
 */
export const LEGACY_HIDDEN_DASHBOARD_CARD_IDS: readonly DashboardCardId[] = ['ai', 'assistant', 'talk'];

/** Type guard used when reading persisted values that may predate this type. */
export function isDashboardCardId(value: unknown): value is DashboardCardId {
  return typeof value === 'string' && (DASHBOARD_CARD_IDS as readonly string[]).includes(value);
}

/**
 * Onboarding / guided-tour settings interface
 */
export interface OnboardingSettings {
  /** True once the user has finished or skipped the first-run guided tour. */
  completed: boolean;
  /**
   * Legacy collective hide flag for the three-card setup journey. Kept only so
   * existing installs keep their hidden cards hidden; new dismissals are stored
   * in `dashboardDismissedCards`.
   */
  dashboardCardsHidden?: boolean;
  /** Dashboard cards the user dismissed individually via their X control. */
  dashboardDismissedCards?: DashboardCardId[];
  /** Progress for the first hands-on tutorial that follows onboarding. */
  tutorials?: TutorialSettings;
}

export type TutorialStatus = 'active' | 'paused' | 'completed' | 'cancelled';

/**
 * Durable tutorial state. Step ids, rather than array indexes, make a paused
 * tutorial safe to resume after copy or step-order changes. The optional
 * nested id is also used as the visual parent for a short prerequisite tour.
 */
export interface TutorialProgress {
  status: TutorialStatus;
  stepId: string;
  flowId?: string;
  processNodeId?: string;
  taskPrompt?: string;
  conversationId?: string;
  recommendedServerName?: string;
  nestedTutorialId?: 'install-web-app' | 'enable-web-app';
}

export interface TutorialSettings {
  bigTutorialStage1?: TutorialProgress;
}

/**
 * Privacy-preserving usage-count settings. Missing values deliberately map to
 * true because this feature is opt-out, while remaining visible and reversible.
 */
export interface TelemetrySettings {
  /** Share at most one anonymous active-install pulse per UTC day. */
  enabled: boolean;
}

/** How broadly the FLUJO web server and MCP Apps sandbox are exposed. */
export type ExposureMode = 'localhost' | 'network' | 'public';

export interface NetworkSettings {
  /**
   * `localhost` binds only to this computer; `network` accepts private-LAN
   * addresses and this machine's hostnames; `public` accepts any hostname and
   * is intended only behind an authenticating HTTPS reverse proxy.
   */
  exposure: ExposureMode;
  /**
   * When true, the MCP Apps sandbox accepts any embedder/child origin instead
   * of enforcing the host-origin allowlist. This disables the cross-origin
   * isolation boundary and is intended only as an escape hatch for hosted
   * deployments behind a reverse proxy that rewrites Host/Referer headers.
   * Defaults to false (secure).
   */
  allowAllMcpAppContent?: boolean;
}

/** Who can open FLUJO now, what was chosen for its next start, and what stands in the way. */
export interface NetworkExposure {
  active: ExposureMode;
  chosen: ExposureMode;
  acceptsAllPages: boolean;
  /** FLUJO opened on this computer only, because nobody could sign in when it started. */
  isHeldBack: boolean;
  isSignInSetUp: boolean;
  installMode: 'git' | 'container' | 'npm' | 'desktop';
  appViewPort: number;
  appViewAddressSet: boolean;
}

/**
 * How much of a chat and of its tools reaches the AI. FLUJO works all of this
 * out from the AI's context window; a value is here only when somebody saved
 * one, and it then wins. Settings > Running and limits shows it and can hand
 * the decision back to FLUJO.
 */
export interface ContextSettings {
  /**
   * Longest tool description, in characters. Missing or 0 sends every
   * description whole. A cut lands on the end of a sentence, and descriptions
   * of single inputs get a quarter of this.
   */
  toolDescriptionMaxChars?: number;
  /**
   * About how many tokens of the newest history stay word for word after a
   * fold into the turn checkpoint (#1877). It can only lower the checkpoint's
   * own share (a quarter of the budget, a third of the fold point at most).
   * A step's own `compactionKeepTokens` wins. Missing uses that share.
   */
  compactionKeepTokens?: number;
  /** Fold the history when it fills this many percent (1-100) of the context window; an AI model's own value wins. */
  compactionThresholdPercent?: number;
  /**
   * How many of the newest messages `compactForWire` keeps word for word in
   * every request (at least 2). Missing keeps the history append-only, so the
   * provider's prompt cache keeps hitting; with a value each turn rewrites the
   * cached start of the request. The saved chat is never changed.
   */
  historyKeepRecentMessages?: number;
}

/**
 * Settings interface containing all application settings
 */
/** Per-workspace switches for reaching a model without a saved flow. Missing means on. */
export interface ModelAccessSettings {
  /** `false` refuses and hides `model-<id>` and `policy/<id>` on the `/v1` API. */
  directModelCalls?: boolean;
  /** `false` refuses Quick Chat and what is built on it: Ask FLUJO and the Flow Generator. */
  quickChat?: boolean;
}

export interface McpSettings {
  /** Start tool servers on first use instead of with FLUJO. Off when missing. */
  lazyStart?: boolean;
  /**
   * Close a tool server nobody used for this many minutes; it starts again on
   * its next use. 0 keeps servers running; missing means 10.
   */
  idleCloseMinutes?: number;
  /**
   * Which folders tool servers may use (#1492): `off`, `auto` (missing: limited
   * only in chats that belong to a project) or `always`. Replaces the old
   * `experimental.restrictMcpFilesystemToRoots` switch; see
   * `src/shared/config/mcpFolderAccess.ts`.
   */
  folderAccess?: McpFolderAccess;
  /**
   * Views of connected apps wait for a click in the chat and the tool tester.
   * Missing shows views of allowed apps at once.
   */
  requireAppLaunchClick?: boolean;
}

export interface Settings {
  speech: SpeechSettings;
  onboarding?: OnboardingSettings;
  telemetry?: TelemetrySettings;
  /** Missing on existing installs; the secure default is localhost-only. */
  network?: NetworkSettings;
  context?: ContextSettings;
  modelAccess?: ModelAccessSettings;
  mcp?: McpSettings;
  /** Size limits for files added to a chat (#1224). Missing values use defaults. */
  chatAttachments?: ChatAttachmentSettings;
}
