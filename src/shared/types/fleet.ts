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
  /** `swarm` events: the swarm on `machineId` the event is about (a pulse from the machine to it). */
  swarmId?: string;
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

/** `POST /api/fleet/machines/[machineId]/open` body: the page to show first (default `/`), e.g. `/chat?conversation=<id>`. */
export interface FleetOpenRequest {
  path?: string;
}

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

export interface FleetAccountRequest {
  provider: FleetProvider;
  label?: string;
  /** Modal: `{tokenId, tokenSecret}`; RunPod: `{apiKey}`; Fly: `{token, org?}`; Docker: `{}`. */
  secret: Record<string, string>;
}

// ---------- Owner API used by the Fleet page (#1888) ----------

/** Every owner route answers a failure as `{ problem }` with the status from `errors.ts`. */
export interface FleetProblemAnswer {
  problem: FleetProblem;
}

export const FLEET_INVITE_PREFIX = 'flujo-fleet:1:';

/** What an invite link carries: `flujo-fleet:1:<base64url(json{address?, machineId, code})>`. */
export interface FleetInvitePayload {
  address?: string;
  machineId: string;
  code: string;
}

function decodeBase64Url(text: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  const base64 = text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '=');
  try {
    const binary = atob(base64);
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
  } catch {
    return null;
  }
}

/**
 * Reads an invite link as a person pastes it (surrounding text, spaces and line breaks from copying are ignored).
 * Null when the text holds no well-formed invite. Checking the code is the inviting machine's job.
 */
export function parseFleetInviteLink(text: string): FleetInvitePayload | null {
  const compact = text.replace(/\s+/g, '');
  const start = compact.indexOf(FLEET_INVITE_PREFIX);
  if (start < 0) return null;
  const json = decodeBase64Url(compact.slice(start + FLEET_INVITE_PREFIX.length).replace(/[^A-Za-z0-9_-].*$/, ''));
  if (!json) return null;
  let value: unknown;
  try { value = JSON.parse(json); } catch { return null; }
  if (!value || typeof value !== 'object') return null;
  const { address, machineId, code } = value as Record<string, unknown>;
  if (typeof machineId !== 'string' || !machineId || typeof code !== 'string' || !code) return null;
  if (address !== undefined && typeof address !== 'string') return null;
  return { machineId, code, ...(address ? { address } : {}) };
}

/**
 * `POST /api/fleet/links/preview {invite}`: what the pasted invite points at, before anything is linked, so the
 * person can compare the four words with the other screen. `name`, `kind` and `flujoVersion` are there when the
 * other machine answered.
 */
export interface FleetLinkPreview {
  machineId: string;
  address?: string;
  fingerprint: string;
  name?: string;
  kind?: FleetMachineKind;
  flujoVersion?: string;
}

/** `POST /api/fleet/accounts`, `…/[accountId]/check` and `POST …/modal-profile` answer `{ account }`. */
export interface FleetAccountAnswer {
  account: FleetProviderAccountView;
}

export type FleetSwarmAction = 'pause' | 'resume' | 'stop';

/**
 * `POST /api/fleet/swarms/[swarmId]/action` for a swarm hosted on another machine (or a FACTORY fleet). Teams on
 * this machine use `PATCH /api/ultrateam/[teamId]` directly.
 */
export interface FleetSwarmActionRequest {
  machineId: string;
  action: FleetSwarmAction;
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
