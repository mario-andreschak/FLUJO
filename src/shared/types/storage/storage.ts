import type { ChatAttachmentSettings } from '@/shared/chatAttachments/limits';
import type { McpFolderAccess } from '@/shared/config/mcpFolderAccess';

/**
 * Enum for storage keys used in the application
 */
export enum StorageKey {
  MODELS = 'models',
  /** The keys a service said it does not know, as fingerprints. */
  REFUSED_KEYS = 'refused_keys',
  /** AIs whose service said that it does not have their model any more. */
  GONE_MODELS = 'gone_models',
  /** Avatar presentation preference; execution remains in the existing runtimes. */
  AVATAR_WORLD = 'avatar_world',
  /** The saved OpenRouter model whose connection the World voice uses. */
  AVATAR_VOICE = 'avatar_voice',
  FLOWS = 'flows',
  /** The person deleted the agent FLUJO comes with, so no start makes it anew. */
  BUILT_IN_AGENT_DELETED = 'built_in_agent_deleted',
  TICKETS = 'tickets',
  /** Starts of automations that still have to run, one file each. */
  SCHEDULER_STARTS = 'scheduler-starts',
  /** Deleted things that can still be brought back, one file each. */
  TRASH = 'trash',
  /** How far each deletion of several things is, and its Undo, one file each. */
  DELETIONS = 'deletions',
  /** Deleted things that something still needs, although the person said that it may rest: which places rest, by thing. */
  MISSING_THINGS_AT_REST = 'missing_things_at_rest',
  /** What took the place of missing things, until that is undone. */
  MISSING_THINGS_REPLACED = 'missing_things_replaced',
  /** After how much money in a month the person wants to be told. */
  MONTH_AMOUNT = 'month_amount',
  MISSING_THINGS_SINCE = 'missing_things_since',
  CHAT_HISTORY = 'history',
  THEME = 'theme',
  // The Modern theme's animated landscape is an independent, default-on
  // appearance preference rather than a feature switch.
  LIVING_WORLD_ENABLED = 'living_world_enabled',
  ENCRYPTION_KEY = 'encryption_key',
  MCP_SERVERS = 'mcp_servers',
  GLOBAL_ENV_VARS = 'global_env_vars',
  /** Where each shared value may go in a team, and what waits for a yes. */
  SHARED_VALUE_PLACES = 'shared_value_places',
  SPEECH_SETTINGS = 'speech_settings',
  SPOTLIGHT_SERVERS = 'spotlight_servers',
  PLANNED_EXECUTIONS = 'planned_executions',
  MCP_AUTO_INSTALL_SETTINGS = 'mcp_auto_install_settings',
  /** In which order people put the agents, automations, apps and machines. */
  LIST_ORDERS = 'list_orders',
  /** Which agents may use the browser and see the screen of this computer. */
  AGENT_PERMISSIONS = 'agent_permissions',
  /** What people allowed for good, and how often this computer asks at least. */
  TOOL_PERMISSIONS = 'tool_permissions',
  /** What each person chose last in a chat of their own: the next one begins like that. */
  LAST_CHOICES = 'last_choices',
  /** The views of apps each person keeps on the dashboard. */
  DASHBOARDS = 'dashboards',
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
  /** Other websites that may use the AI and agent addresses; it belongs to the computer, so it is never copied to another one. */
  WEBSITES = 'websites',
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
  /** FLUJO up to 3.51 kept numbers about notes here. Nothing writes them any more. */
  MEMORY_EMBEDDINGS = 'memory_embeddings',
  /** Persona history cleanup rollout: measuring or cleaning up, and why (#481). */
  PERSONA_RUNTIME_RETENTION_STATE = 'persona_runtime_retention_state',
  /** Persona history cleanup: what the last run left aside, read once per run (#1678). */
  PERSONA_RUNTIME_RETENTION_SET_ASIDE = 'persona_runtime_retention_set_aside',
  /** FACTORY fleets for the page Machines (#1817): address, encrypted viewer and control tokens. */
  FACTORY_FLEETS = 'factory_fleets',
  /** Subscriptions FLUJO already added a model for on its own, so a deleted one never comes back (#1740). */
  SUBSCRIPTION_AUTO_SETUP = 'subscription_auto_setup',
  /** Which upkeep every saved chat has had (savedChatUpkeep.ts). */
  SAVED_CHATS_TIDIED = 'saved_chats_tidied',
}

/** The settings files that hold keys and sign-ins: moved, backed up and locked together. */
export const CREDENTIAL_STORES = [
  StorageKey.MODELS, StorageKey.MCP_SERVERS, StorageKey.GLOBAL_ENV_VARS, StorageKey.REGISTRY_ACCOUNT, StorageKey.A2A_AGENTS,
] as const;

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
 * Onboarding / guided-tour settings interface
 */
export interface OnboardingSettings {
  /** True once the user has finished or skipped the guided tour. */
  completed: boolean;
  /** The place somebody reached in the tutorial. */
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
  /** Only one person signs in here, so without other computers nobody has to. */
  isOnlyPerson: boolean;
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
  /** Work that a closed FLUJO left behind goes on by itself after the start. Missing: it does. */
  goOnAfterRestart?: boolean;
  onboarding?: OnboardingSettings;
  /** The person wants to keep their keys without a password of their own, and to hear no more about it. */
  noPasswordLine?: 'gone';
  telemetry?: TelemetrySettings;
  /** Missing on existing installs; the secure default is localhost-only. */
  network?: NetworkSettings;
  context?: ContextSettings;
  modelAccess?: ModelAccessSettings;
  mcp?: McpSettings;
  /** Size limits for files added to a chat (#1224). Missing values use defaults. */
  chatAttachments?: ChatAttachmentSettings;
}
