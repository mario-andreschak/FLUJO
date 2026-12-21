/**
 * Fleet: shapes shared by the fleet service, its routes and the Fleet page.
 * Design: docs/features/fleet.md.
 */

export const FLEET_PROTOCOL_VERSION = 1 as const;

/** What one machine allows another linked machine to do on it. */
export type FleetScope =
  | 'read'
  | 'chat'
  | 'models'
  | 'tools'
  | 'manage'
  | 'operate'
  | 'logins'
  | 'impersonate';

export const FLEET_SCOPES: readonly FleetScope[] = [
  'read', 'chat', 'models', 'tools', 'manage', 'operate', 'logins', 'impersonate',
];

/** Own devices of the same person get every scope unless the person narrows it. */
export const OWN_DEVICE_SCOPES: readonly FleetScope[] = FLEET_SCOPES;

export type FleetProvider = 'docker' | 'modal' | 'runpod' | 'fly';
export const FLEET_PROVIDERS: readonly FleetProvider[] = ['docker', 'modal', 'runpod', 'fly'];

/** Where a FLUJO runs. `desktop` covers every install a person started by hand. */
export type FleetMachineKind = 'desktop' | 'server' | FleetProvider;

export type FleetMachineState =
  | 'online'
  | 'offline'
  | 'sleeping'
  | 'waking'
  | 'starting'
  | 'creating'
  | 'stopping'
  | 'deleting'
  | 'failed'
  | 'unknown';

/** How this FLUJO reaches a machine right now. */
export type FleetRoute = 'local' | 'direct' | 'reverse' | 'relay' | 'none';

export type FleetPowerMode = 'always-on' | 'sleep-when-idle';

export type FleetErrorCode =
  | 'PEER_UNREACHABLE'
  | 'PEER_TIMEOUT'
  | 'PEER_REFUSED'
  | 'SIGNATURE_REJECTED'
  | 'NOT_LINKED'
  | 'LINK_REVOKED'
  | 'SCOPE_DENIED'
  | 'INVITE_INVALID'
  | 'INVITE_EXPIRED'
  | 'INVITE_USED'
  | 'CLOCK_SKEW'
  | 'REPLAYED'
  | 'VERSION_MISMATCH'
  | 'SELF_LINK'
  | 'ACCOUNT_NOT_LINKED'
  | 'PROVIDER_AUTH_REJECTED'
  | 'PROVIDER_PERMISSION'
  | 'PROVIDER_QUOTA'
  | 'PROVIDER_NO_CAPACITY'
  | 'PROVIDER_BALANCE_LOW'
  | 'PROVIDER_UNAVAILABLE'
  | 'PROVIDER_REFUSED'
  | 'DOCKER_NOT_RUNNING'
  | 'MACHINE_NOT_FOUND'
  | 'MACHINE_BOOT_FAILED'
  | 'MACHINE_BUSY'
  | 'COPY_PARTIAL'
  | 'LOGIN_NOT_COPYABLE'
  | 'INVALID_REQUEST'
  | 'INTERNAL';

/** Every fleet failure. `message` is for the person; `detail` keeps the provider's or peer's own words. */
export interface FleetProblem {
  code: FleetErrorCode;
  message: string;
  detail?: string;
  action?: string;
  /** A page the person can open to fix it (provider console, docs). */
  href?: string;
  at: string;
}

/** The public, self-signed description of one FLUJO install. */
export interface FleetMachineCard {
  protocol: typeof FLEET_PROTOCOL_VERSION;
  machineId: string;
  /** Raw Ed25519 public key, base64url. */
  publicKey: string;
  name: string;
  kind: FleetMachineKind;
  flujoVersion: string;
  platform: string;
  /** https (or loopback http) origins where this FLUJO answers fleet requests. */
  addresses: string[];
  issuedAt: string;
}

export interface SignedFleetMachineCard {
  card: FleetMachineCard;
  /** Ed25519 signature over the canonical JSON of `card`, base64url. */
  signature: string;
}

/** A cloud machine this FLUJO created and manages. */
export interface FleetProviderMachineRef {
  provider: FleetProvider;
  accountId: string;
  /** The provider's own id (container id, sandbox id, pod id, Fly machine id). */
  providerMachineId: string;
  /** Provider-side names that must be kept for cleanup (Fly app, Modal app, volume, snapshot image). */
  resources: Record<string, string>;
  region?: string;
  size: FleetMachineSize;
  power: FleetPowerMode;
  /** Minutes without fleet calls, chats or running swarms before sleep-when-idle machines sleep. */
  idleMinutes: number;
  url?: string;
  image: string;
  createdAt: string;
}

export interface FleetMachineSize {
  cpus: number;
  memoryGb: number;
  diskGb: number;
  /** Provider-specific GPU type id; omitted for CPU machines. */
  gpu?: string;
}

/** One linked machine as stored on this install. */
export interface FleetLinkRecord {
  machineId: string;
  card: FleetMachineCard;
  /** What the other machine may do here. */
  scopesGranted: FleetScope[];
  /** What the other machine said this machine may do there. */
  scopesHeld: FleetScope[];
  pairedAt: string;
  lastSeenAt?: string;
  lastRoute?: FleetRoute;
  revokedAt?: string;
  managed?: FleetProviderMachineRef;
  /** Names of copied logins this machine is the home of (Codex login roaming). */
  loginHomes?: string[];
  /** The name the person gave this machine here; shown instead of `card.name`. */
  localName?: string;
  /** An address learned outside the signed card (the invite link), tried after `managed.url` and before `card.addresses`. */
  address?: string;
}

export interface FleetCostHint {
  /** While running. */
  perHourUsd?: number;
  /** While asleep (storage). */
  sleepingPerMonthUsd?: number;
  note?: string;
}

export interface FleetResourceCounts {
  models: number;
  agents: number;
  tools: number;
  chats: number;
  runningChats: number;
  personas: number;
  swarms: number;
}

export type FleetMachineControl =
  | 'open'
  | 'wake'
  | 'sleep'
  | 'restart'
  | 'resize'
  | 'set-power'
  | 'copy'
  | 'rename'
  | 'unlink'
  | 'delete';

export interface FleetControlState {
  available: boolean;
  /** Why it is not available, in plain words. */
  why?: string;
}

export interface FleetMachineView {
  machineId: string;
  name: string;
  kind: FleetMachineKind;
  isThis: boolean;
  state: FleetMachineState;
  route: FleetRoute;
  flujoVersion?: string;
  platform?: string;
  lastSeenAt?: string;
  scopesGranted: FleetScope[];
  scopesHeld: FleetScope[];
  managed?: Omit<FleetProviderMachineRef, 'resources'>;
  cost?: FleetCostHint;
  resources?: FleetResourceCounts;
  swarms: FleetSwarmSummary[];
  controls: Record<FleetMachineControl, FleetControlState>;
  problem?: FleetProblem;
  /** Four words both sides show while pairing and afterwards, to compare. */
  fingerprint: string;
}

export type FleetSwarmKind = 'ultrateam' | 'factory-fleet';
export type FleetSwarmMemberState = 'working' | 'waiting' | 'idle' | 'paused' | 'failed' | 'stopped' | 'done' | 'unknown';

export interface FleetSwarmMemberSummary {
  name: string;
  role: string;
  state: FleetSwarmMemberState;
  model?: string;
  effort?: string;
  /** Machine running this member's turns. */
  machineId?: string;
  currentTask?: string;
  lastError?: string;
}

export interface FleetSwarmSummary {
  swarmId: string;
  kind: FleetSwarmKind;
  /** Machine that hosts the swarm's board. */
  machineId: string;
  title: string;
  status: string;
  members: FleetSwarmMemberSummary[];
  tasks: { open: number; working: number; review: number; done: number };
  conversationId?: string;
  updatedAt?: string;
  /** The workspace an Ultrateam belongs to, when it is not the default one (open it with `?workspace=`). */
  workspace?: string;
}

export type FleetAccountStatus = 'linked' | 'invalid' | 'unchecked';

export interface FleetProviderAccountView {
  accountId: string;
  provider: FleetProvider;
  label: string;
  status: FleetAccountStatus;
  /** Who the provider says the key belongs to (email, workspace, org). */
  identity?: string;
  balanceUsd?: number;
  checkedAt?: string;
  problem?: FleetProblem;
}

export interface FleetEvent {
  id: string;
  at: string;
  machineId?: string;
  kind:
    | 'machine.linked'
    | 'machine.unlinked'
    | 'machine.state'
    | 'machine.created'
    | 'machine.deleted'
    | 'machine.step'
    | 'rpc'
    | 'copy'
    | 'swarm'
    | 'problem';
  text: string;
  problem?: FleetProblem;
  /** For pulses on the map: the machine a call went to. */
  toMachineId?: string;
  /** `machine.step`: the creation this step belongs to (before the new machine has a fleet id). */
  creationId?: string;
  /** `machine.step`: which step of creating a cloud machine. */
  step?: FleetCreationStep;
}

export interface FleetOverview {
  thisMachine: FleetMachineView;
  machines: FleetMachineView[];
  accounts: FleetProviderAccountView[];
  swarms: FleetSwarmSummary[];
  events: FleetEvent[];
}

// ---------- Owner API (browser → this FLUJO) ----------

export interface FleetInvite {
  code: string;
  inviteLink: string;
  fingerprint: string;
  expiresAt: string;
}

export interface FleetLinkRequest {
  invite: string;
  name?: string;
  scopes?: FleetScope[];
}

export interface FleetLinkPatch {
  name?: string;
  scopesGranted?: FleetScope[];
}

export type FleetCopyItemKind = 'model' | 'mcp-server' | 'flow' | 'persona' | 'login' | 'setting';

export interface FleetCopyItem {
  kind: FleetCopyItemKind;
  /** Record id; for `login`: 'codex' or 'claude:<modelId>'. */
  id: string;
}

export interface FleetCopyRequest {
  items: FleetCopyItem[];
  withSecrets: boolean;
}

export interface FleetCopyResultItem {
  item: FleetCopyItem;
  ok: boolean;
  problem?: FleetProblem;
}

export interface FleetCopyResult {
  results: FleetCopyResultItem[];
}

export interface FleetCreateMachineRequest {
  provider: FleetProvider;
  accountId: string;
  name: string;
  size: FleetMachineSize;
  region?: string;
  power: FleetPowerMode;
  idleMinutes?: number;
  copy?: FleetCopyRequest;
}

export type FleetMachineAction =
  | { action: 'wake' }
  | { action: 'sleep' }
  | { action: 'restart' }
  | { action: 'resize'; size: FleetMachineSize }
  | { action: 'set-power'; power: FleetPowerMode; idleMinutes?: number }
  | { action: 'delete' };

export interface FleetOpenResult {
  /** Loopback URL of the impersonation view, including its one-time ticket. */
  url: string;
  expiresAt: string;
}

export interface FleetRemoteResources {
  models: Array<{ id: string; name: string; provider?: string }>;
  agents: Array<{ id: string; name: string }>;
  tools: Array<{ name: string; tools: number; status?: string }>;
  chats: Array<{ id: string; title: string; updatedAt?: string; running?: boolean }>;
  personas: Array<{ id: string; name: string }>;
}

/** `POST /api/fleet/invites` body. The address defaults to this machine's first public address. */
export interface FleetInviteRequest {
  ttlMinutes?: number;
  /** What the machine that uses the invite may do here; every scope when left out. */
  scopes?: FleetScope[];
  address?: string;
}

/** `POST /api/fleet/links` answer. */
export interface FleetLinkResult {
  link: FleetLinkRecord;
  /** Four words over both keys; both machines show the same words (`FleetMachineView.fingerprint`). */
  fingerprint: string;
  /** Four words over the other machine's key: the words its invite showed. */
  inviteFingerprint: string;
}

/** `DELETE /api/fleet/links/[machineId]` answer. The link is removed here either way. */
export interface FleetUnlinkResult {
  /** Whether the other machine heard about it (else it learns on its next call, which answers LINK_REVOKED). */
  peerTold: boolean;
  problem?: FleetProblem;
}

/** `GET` and `PATCH /api/fleet/this`. */
export interface FleetThisMachine extends SignedFleetMachineCard {
  /** Four words over this machine's key: what invites from here show. */
  fingerprint: string;
}

/**
 * `GET /api/fleet/local/describe` (scope `read`): what a machine tells its linked machines about itself, for the
 * Fleet page and the resources view. Names only, never secrets.
 */
export interface FleetLocalDescription extends SignedFleetMachineCard {
  /** `tools` counts tool servers. */
  counts: FleetResourceCounts;
  resources: FleetRemoteResources;
  swarms: FleetSwarmSummary[];
  /** When a linked machine last used this one (status reads excluded). */
  lastFleetCallAt?: string;
  /** Parts that could not be read; everything else is still filled in. */
  problems?: FleetProblem[];
}

export interface FleetAccountRequest {
  provider: FleetProvider;
  label?: string;
  /** Modal: `{tokenId, tokenSecret}`; RunPod: `{apiKey}`; Fly: `{token, org?}`; Docker: `{}`. */
  secret: Record<string, string>;
}

// ---------- Peer protocol (machine → machine, signed) ----------

export const FLEET_HEADERS = {
  from: 'x-flujo-fleet-from',
  to: 'x-flujo-fleet-to',
  time: 'x-flujo-fleet-time',
  nonce: 'x-flujo-fleet-nonce',
  signature: 'x-flujo-fleet-signature',
  internal: 'x-flujo-fleet-internal',
} as const;

export interface FleetPairRequest {
  card: FleetMachineCard;
  cardSignature: string;
  /** Scopes the caller grants the target on the caller. */
  scopesGranted: FleetScope[];
  /** HMAC-SHA256(code, "flujo-fleet-pair:v1\n" + canonical(card) + "\n" + targetMachineId), base64url. */
  proof: string;
  /** The invite's machine id, to refuse a link to the wrong machine. */
  targetMachineId: string;
}

export interface FleetPairResponse {
  card: FleetMachineCard;
  cardSignature: string;
  scopesGranted: FleetScope[];
  proof: string;
}

export interface FleetRpcRequest {
  id: string;
  method: string;
  /** Path and query on the target, starting with `/`. */
  path: string;
  headers?: Record<string, string>;
  /** Request body, base64. */
  body?: string;
  /** Relay only: final target. */
  relayTo?: string;
  /** A status read: the target does not count it as use (sleep-when-idle machines may still go to sleep). */
  background?: boolean;
}

/** One piece of an answer on the reverse inbox. The first carries status and headers. */
export interface FleetRpcReplyChunk {
  id: string;
  seq: number;
  status?: number;
  headers?: Record<string, string>;
  /** Base64 body bytes. */
  data?: string;
  done?: boolean;
  problem?: FleetProblem;
}

// ---------- Cloud machines and provider accounts (#1885, #1886) ----------

export type FleetSizePresetId = 'small' | 'medium' | 'large';
export const FLEET_SIZE_PRESET_IDS: readonly FleetSizePresetId[] = ['small', 'medium', 'large'];

/** A size the person can pick for a new cloud machine, with the provider's own machine type and an honest cost hint. */
export interface FleetSizePreset {
  id: FleetSizePresetId;
  size: FleetMachineSize;
  /** The provider's name for the machine type (`cpu3c x2`, `shared-cpu-1x`, …). */
  providerType: string;
  cost: FleetCostHint;
}

/** The steps of creating a cloud machine, in order. Each is shown as a `machine.step` fleet event. */
export type FleetCreationStep = 'prepare' | 'create' | 'boot' | 'link' | 'copy' | 'done';
export const FLEET_CREATION_STEPS: readonly FleetCreationStep[] = ['prepare', 'create', 'boot', 'link', 'copy', 'done'];

export type FleetCreationState = 'running' | 'done' | 'failed' | 'cleaning-up' | 'cleaned-up';

/** A cloud machine being made (or recently made), for the page to show progress after a reload. */
export interface FleetMachineCreationView {
  creationId: string;
  provider: FleetProvider;
  accountId: string;
  name: string;
  state: FleetCreationState;
  step: FleetCreationStep;
  /** The new machine's fleet id once it answered. */
  machineId?: string;
  address?: string;
  problem?: FleetProblem;
  startedAt: string;
  updatedAt: string;
}

/** `POST /api/fleet/machines` answers at once; progress arrives as `machine.step` events with this `creationId`. */
export interface FleetCreateMachineResult {
  creationId: string;
}

/** What `GET /api/fleet/machines` gives the page for the "Add a cloud FLUJO" dialog. */
export interface FleetMachinesInfo {
  creations: FleetMachineCreationView[];
  sizes: Record<FleetProvider, FleetSizePreset[]>;
}

/** The local Modal login FLUJO can offer to import. Secrets never leave the server. */
export interface FleetModalProfileOffer {
  available: boolean;
  workspace?: string;
  /** Where the login was found: `MODAL_TOKEN_ID`/`MODAL_TOKEN_SECRET` or a profile in `~/.modal.toml`. */
  source?: 'environment' | 'profile';
  profile?: string;
  problem?: FleetProblem;
}

/** `GET /api/fleet/accounts`. */
export interface FleetAccountsInfo {
  accounts: FleetProviderAccountView[];
}

/** What a linked machine says about itself on `GET /api/fleet/local/describe`, as far as sleeping when idle needs it. */
export interface FleetLocalBusyState {
  /** True while chats, agent runs or swarms are working on that machine. */
  busy?: boolean;
  resources?: Partial<FleetResourceCounts>;
  swarms?: Array<Pick<FleetSwarmSummary, 'status'>>;
}

/** `POST /api/fleet/machines/[machineId]/actions`: where the machine stands after the action. */
export interface FleetMachineActionResult {
  machineId: string;
  state: FleetMachineState;
  address?: string;
}
