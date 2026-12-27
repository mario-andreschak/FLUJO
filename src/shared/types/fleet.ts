/**
 * Fleet: shapes shared by the fleet service, its routes and the Fleet page.
 * Design: docs/features/fleet.md.
 */
import type { AiPayment } from '@/shared/fleetModels';
import type { ProblemCode } from '../problemCodes';
import type { ProblemValues } from '../refusal';

import type { FileChange, FileStep } from './earlierFiles';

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

/**
 * The most a link made by an introduction allows each way (docs/features/fleet.md, "Introductions"): never `manage`,
 * `logins` or `impersonate`, and never more than the introducing FLUJO itself may do on that machine.
 */
export const FLEET_INTRODUCED_SCOPES: readonly FleetScope[] = ['read', 'chat', 'models', 'tools', 'operate'];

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
  | 'NOT_USED_HERE'
  | 'LINK_REVOKED'
  | 'SCOPE_DENIED'
  | 'INVITE_INVALID'
  | 'INVITE_EXPIRED'
  | 'INVITE_USED'
  | 'CLOCK_SKEW'
  | 'DISK_FULL'
  | 'LOCKED'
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
  | 'SWARM_NOT_FOUND'
  | 'MACHINE_BOOT_FAILED'
  | 'MACHINE_BUSY'
  | 'COPY_PARTIAL'
  | 'LOGIN_NOT_COPYABLE'
  | 'INVALID_REQUEST'
  | 'INTERNAL'
  | 'ROUTE_MISMATCH'
  | 'PROGRAM_MISSING'
  | 'APP_PROGRAM_MISSING'
  | 'APP_OFF_THERE'
  | 'KEY_STAYS'
  | 'IMAGE_NOT_PUBLISHED'
  | 'KEY_STORE_LOCKED'
  | 'KEY_SECRET_MISSING';

/** Every fleet failure. `message` is for the person; `detail` keeps the provider's or peer's own words. */
export interface FleetProblem {
  code: FleetErrorCode;
  message: string;
  detail?: string;
  action?: string;
  /** A page the person can open to fix it (provider console, docs). */
  href?: string;
  /**
   * A relay's refusal: the machine the call was for, which the relay has no link with, so it can never pass calls on to
   * it. The caller then leaves that relay out for that machine for a while.
   */
  notLinkedWith?: string;
  /**
   * A relay's refusal: the machine the call was for keeps an open line there, but over plain http, and the call
   * carries keys or logins. The relay still passes other calls on, so the caller does not leave it out.
   */
  needsEncryptedRoute?: boolean;
  /** The machine surely never got the call. */
  undelivered?: true;
  /** Why exactly, where FLUJO has a sentence for it. */
  refusal?: { code: ProblemCode; values?: ProblemValues };
  /** CLOCK_SKEW: how far the clock of the machine that says so is ahead of the caller's; below zero, behind it. */
  clockAheadMs?: number;
  /** CLOCK_SKEW: the machine that says so. A relay passes on what the machine behind it says. */
  saidBy?: string;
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
  /**
   * Home-network addresses where this FLUJO also answers encrypted, with its own key as the certificate. Kept apart from
   * `addresses` because a FLUJO that does not know them cannot use them. Absent on the card of an older FLUJO.
   */
  encryptedAddresses?: string[];
  issuedAt: string;
  /**
   * A cloud machine that sleeps when idle, as the machine that manages it set it up. Absent for machines that stay
   * on. Linked machines keep their open line on it only while they used it within `idleMinutes`.
   */
  power?: FleetCardPower;
}

export interface FleetCardPower {
  mode: FleetPowerMode;
  idleMinutes: number;
}

export interface SignedFleetMachineCard {
  card: FleetMachineCard;
  /** Ed25519 signature over the canonical JSON of `card`, base64url. */
  signature: string;
}

/** What `GET /api/fleet/protocol/card?challenge=<nonce>&address=<origin>` adds: proof the machine holds its key. */
export interface FleetRouteChallengeAnswer {
  nonce: string;
  /** The origin the caller said it used. */
  address: string;
  /** Ed25519 over `flujo-fleet-route:v1\n<nonce>\n<address>` by the card's key, base64url. */
  signature: string;
}

export interface FleetChallengedCard extends SignedFleetMachineCard {
  challenge?: FleetRouteChallengeAnswer;
}

/**
 * What kind of address a machine has, which decides who can use it: `public` from anywhere (cloud FLUJOs,
 * Cloudflare tunnels), `tailnet` from the person's Tailscale network, `network` from the same home network
 * (encrypted with the machine's own key; an older FLUJO there only takes plain http, and keys and logins never
 * travel that way), `loopback` from the same computer.
 */
export type FleetAddressKind = 'public' | 'tailnet' | 'network' | 'loopback';

/** `GET /api/fleet/reach/card` (peer, `read`): this machine's signed card, plus what it knows of `?machineId=`. */
export interface FleetReachCardAnswer extends SignedFleetMachineCard {
  /** Addresses this machine knows for the machine named in `?machineId=` (hints; each is checked before use). */
  known?: { machineId: string; addresses: string[] };
}

/** `POST /api/fleet/reach/card` answer: whether the other machine stored the caller's new card. */
export interface FleetReachCardNoticeResult {
  updated: boolean;
}

export type FleetCloudflareMode = 'quick' | 'named';

/** The installation-wide reach settings (`<data>/fleet/reach.json`), as the page sees them. Secrets never leave. */
export interface FleetReachSettingsView {
  /** "In the home network". */
  network: boolean;
  /** "Reach this FLUJO over Tailscale". */
  tailscale: boolean;
  cloudflare: {
    enabled: boolean;
    mode: FleetCloudflareMode;
    /** Named tunnel: the public host name the person routed to this FLUJO in Cloudflare. */
    hostname?: string;
    /** Named tunnel: whether a tunnel token is saved (the token itself never leaves this FLUJO). */
    tokenSaved: boolean;
    /** Where cloudflared is, when the person named it. */
    program?: string;
  };
}

export type FleetReachPartState = 'off' | 'starting' | 'on' | 'restarting' | 'not-installed' | 'signed-out' | 'failed';

export interface FleetReachAddressView {
  address: string;
  kind: FleetAddressKind;
  /** Where it comes from: FLUJO_FLEET_PUBLIC_URL, the home network, Tailscale, a Cloudflare tunnel, or the machine that manages this one. */
  source: 'setting' | 'network' | 'tailscale' | 'cloudflare' | 'provider';
}

/** `GET` and `PATCH /api/fleet/reach`: the settings and what runs right now. */
export interface FleetReachView {
  settings: FleetReachSettingsView;
  listener: {
    state: FleetReachPartState;
    /** The port of the protocol-only listener (also what Tailscale and the tunnel point at). */
    port?: number;
    /** `network` when other computers can reach it, `loopback` when only Tailscale or the tunnel use it. */
    reach?: 'network' | 'loopback';
    problem?: FleetProblem;
  };
  tailscale: {
    state: FleetReachPartState;
    /** The machine's name on the tailnet, when Tailscale is signed in. */
    dnsName?: string;
    address?: string;
    problem?: FleetProblem;
  };
  cloudflare: {
    state: FleetReachPartState;
    mode: FleetCloudflareMode;
    address?: string;
    /** Quick tunnels hold every answer until it is complete; FLUJO reads streams through them in pieces. */
    buffered?: boolean;
    /** Times the tunnel was started again after it stopped. */
    restarts: number;
    program?: string;
    problem?: FleetProblem;
  };
  /** FLUJO runs in a container (Docker) whose addresses no other computer reaches, and nobody has set the one to use. */
  isInsideContainer?: boolean;
  /** Every address this machine's card offers now. */
  addresses: FleetReachAddressView[];
  /** Linked machines that have not heard about the newest addresses yet. */
  pendingNotices: number;
  noticeProblem?: FleetProblem;
}

/** `PATCH /api/fleet/reach`: only the parts sent change. An empty `token` removes the saved one. */
export interface FleetReachPatch {
  network?: boolean;
  tailscale?: boolean;
  cloudflare?: {
    enabled?: boolean;
    mode?: FleetCloudflareMode;
    hostname?: string;
    token?: string;
    program?: string;
  };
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
  /**
   * Since when no route reached this machine. Set when the activity list said so and cleared with its "can be reached
   * again" line, so a restart neither repeats the first nor loses the second.
   */
  unreachableSince?: string;
  /**
   * Since when this machine took too long to answer. Kept apart from `unreachableSince` because a busy machine may
   * still be online; cleared when it answers again.
   */
  slowSince?: string;
  /** What this machine was asked when it took too long. Everything else it answers does not count as "answers again". */
  slowKinds?: string[];
  /** The relay that passed calls on to this machine last time, when `lastRoute` is `relay`. */
  lastRelayVia?: string;
  revokedAt?: string;
  /**
   * Of a removed link: which of the two machines disconnected the other one, and what the link was before. That machine
   * can connect it again without an invitation. `peerTold`: the other one heard of it, so it has to agree; while it has
   * not answered yet, the link is not removed any more and this is still here.
   */
  ended?: Pick<FleetLinkRecord, 'scopesGranted' | 'scopesHeld' | 'introducedBy'> & { by: 'here' | 'there'; peerTold: boolean };
  managed?: FleetProviderMachineRef;
  /** Names of copied logins this machine is the home of (Codex login roaming). */
  loginHomes?: string[];
  /** The name the person gave this machine here; shown instead of `card.name`. */
  localName?: string;
  /** An address learned outside the signed card (the invite link), tried after `managed.url` and before `card.addresses`. */
  address?: string;
  /** Addresses other linked machines told about (hints, newest first); each is checked as this machine before use. */
  learnedAddresses?: string[];
  /** Set when a FLUJO that may change settings on both machines linked them by introducing them. */
  introducedBy?: FleetIntroducer;
}

/** The FLUJO that linked two of its machines with each other (docs/features/fleet.md, "Introductions"). */
export interface FleetIntroducer {
  machineId: string;
  /** Its name here when it made the introduction. */
  name: string;
  at: string;
}

/** One cost remark as a code with its numbers, so the page words it in the person's language. */
export type FleetCostNoteCode =
  | 'runs-here'
  | 'plus-gpu'
  | 'busy-up-to'
  | 'month-mostly-idle'
  | 'month-always-on'
  | 'plus-volume'
  | 'asleep-free'
  | 'sleeps-itself'
  | 'asleep-volume'
  | 'asleep-disk-double'
  | 'gpu-price-later'
  | 'exact-rate-later';

export interface FleetCostNote {
  code: FleetCostNoteCode;
  usd?: number;
  gb?: number;
  gpu?: string;
}

export interface FleetCostHint {
  /** While running. */
  perHourUsd?: number;
  /** While asleep (storage). */
  sleepingPerMonthUsd?: number;
  /** The remarks in English, for agent tools and older pages. */
  note?: string;
  notes?: FleetCostNote[];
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
  | 'update'
  | 'resize'
  | 'set-power'
  | 'copy'
  | 'rename'
  | 'unlink'
  | 'delete';

/** Why a control is off, as a code the page words in the person's language (`why` keeps the English words). */
export type FleetControlReason =
  | 'not-managed'
  | 'no-impersonate'
  | 'unreachable'
  | 'awake'
  | 'not-running'
  | 'no-copy-scope'
  | 'this-flujo'
  | 'fixed-disk';

export interface FleetControlState {
  available: boolean;
  /** Why it is not available, in plain words. */
  why?: string;
  reason?: FleetControlReason;
}

/** What this FLUJO knows about one address of a linked machine (`routeViews` in services/fleet/routes.ts). */
export interface FleetRouteView {
  address: string;
  kind: FleetAddressKind;
  /** `verified`: the machine answered there with its own key; `mismatch`: another machine answers there. */
  state: 'verified' | 'mismatch' | 'failed' | 'unchecked';
  /** How long its last check took, in milliseconds. */
  ms?: number;
  checkedAt?: string;
  /** When a signed call last went through on it. */
  answeredAt?: string;
  problem?: FleetProblem;
}

export interface FleetMachineView {
  machineId: string;
  name: string;
  kind: FleetMachineKind;
  isThis: boolean;
  state: FleetMachineState;
  route: FleetRoute;
  flujoVersion?: string;
  /** There is a newer FLUJO than the one this machine runs. */
  newerVersion?: string;
  platform?: string;
  lastSeenAt?: string;
  /** The machine answers, but its description took too long: what is shown here is from this time. */
  slowDescriptionAt?: string;
  /** What is shown is what the machine said at this time; it is being asked again now. */
  asOf?: string;
  /** The machine still reads what works there, so nothing says yet that it is idle. */
  stillReading?: boolean;
  scopesGranted: FleetScope[];
  scopesHeld: FleetScope[];
  managed?: Omit<FleetProviderMachineRef, 'resources'>;
  cost?: FleetCostHint;
  resources?: FleetResourceCounts;
  /** Chats at work there go on by themselves after a restart, as its owner chose. Left out: the machine did not say. */
  goesOnAfterRestart?: boolean;
  swarms: FleetSwarmSummary[];
  controls: Record<FleetMachineControl, FleetControlState>;
  problem?: FleetProblem;
  /** What the machine was told from here: on its way, or, with `problem`, why it did not work the last time. */
  told?: FleetToldAction;
  /** Four words both sides show while pairing and afterwards, to compare. */
  fingerprint: string;
  /**
   * Why calls between the two on the home network are not encrypted, when they are not: the machine runs an older
   * FLUJO, only answers there at an address without encryption, or only reaches this FLUJO at such an address. Keys,
   * logins and screens then take another route or none.
   */
  homeNetworkNotEncrypted?: 'older-version' | 'its-address' | 'our-address';
  /** Each address this FLUJO knows for the machine, best first (left out by older FLUJOs). */
  routes?: FleetRouteView[];
  /** The FLUJO that linked this machine with this one by introducing them, named as this FLUJO names it. */
  introducedBy?: { machineId: string; name: string };
  /** Its FLUJO is too old to be introduced to the other machines. */
  notIntroduced?: boolean;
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
  /** Its machine does not answer now: everything here is from then. */
  asOf?: string;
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
  /** When `balanceUsd` was read; older than `checkedAt` when the last answer came without a balance (#1976). */
  balanceReadAt?: string;
  /** When the provider last answered; status and identity are from then. */
  checkedAt?: string;
  problem?: FleetProblem;
  /** The last read could not reach the provider (offline, its rate limit): the values above stay from `checkedAt`. */
  failedRead?: { at: string; problem: FleetProblem };
  /** The provider is being asked again right now; the next overview read has the answer (#1976). */
  reading?: true;
  /** Names of the machines made with it, also those still being made or cleaned up. */
  machines?: string[];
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
    | 'machine.introduced'
    | 'machine.named'
    | 'machine.reachable'
    | 'rpc'
    | 'copy'
    | 'swarm'
    | 'change'
    | 'in-step'
    | 'answer'
    | 'keys'
    | 'problem';
  text: string;
  problem?: FleetProblem;
  /** `machine.reachable`: whether the machine had been away or had taken too long to answer. */
  recoveredFrom?: 'away' | 'slow';
  /** For pulses on the map: the machine a call went to. */
  toMachineId?: string;
  /** `copy`: what went in which direction, including each item that failed. */
  copy?: {
    direction: 'to' | 'from';
    items: Array<Pick<FleetCopyResultItem, 'item' | 'name' | 'ok'>>;
  };
  /** `machine.step`: the creation this step belongs to (before the new machine has a fleet id). */
  creationId?: string;
  /** `machine.step`: which step of creating a cloud machine. */
  step?: FleetCreationStep;
  /** `swarm` events: the swarm on `machineId` the event is about (a pulse from the machine to it). */
  swarmId?: string;
  /**
   * `machine.named`: the new name, and who took it: this FLUJO (`this`, named by the machine in `machineId` when there
   * is one) or the machine in `machineId` (`machine`), which took the name it has here.
   */
  named?: { name: string; of: 'this' | 'machine' };
  /** `change`: what the work of the machine in `machineId` changed here, or what an agent here deleted on `toMachineId`. */
  changed?: Pick<MachineChangeView, 'kind' | 'what' | 'name'>;
  /** `answer`: an answer from here reached the machine in `machineId` too late. `by`: the machine it was answered on, when that is known. */
  answer?: { chat: string; by?: string };
  /** `keys`: the file that opens the saved keys was damaged or missing. It is back, or what it opened is lost. */
  keys?: 'restored' | 'lost';
  /** `keys`: whose saved keys they are, where this FLUJO has several workspaces. */
  workspace?: string;
  /** `in-step`: how many things the machine in `machineId` got, or kept as they are there, and the only one's name. */
  inStep?: { outcome: 'sent' | 'left-alone'; count: number; only?: { kind: FleetKeptKind; name: string } };
}

// ---------- Changes made by the work of linked machines (#1926) ----------

/** `app` is a tool server, `persona` an agent with memory, `files` a project folder. */
export type MachineChangeKind = 'agent' | 'model' | 'app' | 'persona' | 'files' | 'setting';

/** `GET /api/fleet/changes` lists these: what linked machines' work changed here since the person last looked. */
export interface MachineChangeView {
  id: string;
  /** Changes whenever the note changes, including another save of the same item. */
  revision: string;
  kind: MachineChangeKind;
  /** The agent's, AI model's or persona's id, the app's name, the folder, or the setting's storage key. */
  itemId: string;
  name: string;
  what: 'added' | 'changed' | 'deleted';
  /** Every machine whose work changed it, the latest last. */
  by: Array<{ machineId: string; name: string; at: number }>;
  /** `files`: that work, or a program it started, goes on in the folder. */
  goesOn?: boolean;
}

/** One value that differs. Keys and passwords are masked on both sides. */
export interface MachineChangeValue {
  /** The step of an agent the value belongs to; with `field: 'step'` the step itself was added or removed. */
  step?: string;
  field: string;
  before: string | null;
  after: string | null;
}

/** `GET /api/fleet/changes/[changeId]`. */
export interface MachineChangeDetail extends MachineChangeView {
  values: MachineChangeValue[];
  /** `files`: what is different since before the first change. */
  files?: Array<FileChange & Partial<Pick<FileStep, 'lines' | 'noLines'>>>;
  /** False when the state before the change is no longer stored. */
  canUndo: boolean;
}

/** `POST /api/fleet/changes/[changeId]`: take the change back, or keep it and stop showing it. */
export interface MachineChangeActionRequest {
  action: 'undo' | 'keep';
  /** The revision shown when the person chose the action. */
  revision: string;
}

export interface MachineChangeActionAnswer {
  /** Files another program holds: they are as before, and the change goes on with only these. */
  filesLeft: string[];
  /** Another machine changed the note after it was shown, so no action was taken. */
  changed?: true;
}

export interface FleetOverview {
  thisMachine: FleetMachineView;
  machines: FleetMachineView[];
  accounts: FleetProviderAccountView[];
  swarms: FleetSwarmSummary[];
  events: FleetEvent[];
  /** Left out by FLUJOs from before introductions. */
  introductions?: FleetIntroductionsView;
  /** How this FLUJO protects Fleet's own keys. Left out by FLUJOs from before it was shown. */
  secrets?: FleetSecretsView;
}

/**
 * What protects Fleet's own keys (this FLUJO's identity, invite codes, cloud accounts and the secrets of the cloud
 * machines it made): the operator's secret file (`FLUJO_ENCRYPTION_SECRET_FILE`), the sealing secret Fleet gave a
 * cloud machine (`FLUJO_FLEET_SEAL_SECRET`), the system key in the operating system's key store, or, when none of them
 * can be used, basic protection: anyone who copies the data folder can read them, also when the workspace has a
 * password. Basic protection moves to a stronger one on its own once FLUJO notices one.
 */
export type FleetSealSource = 'operator-file' | 'environment' | 'system-key' | 'basic';

export interface FleetSecretsView {
  protection: FleetSealSource;
  /** The protection does not answer just now (a locked keyring, an unreadable secret file); FLUJO keeps trying. */
  problem?: FleetProblem;
  /**
   * With basic protection: `none` when this computer offers no key store FLUJO can use, `not-answering` when it has
   * one that did not answer when Fleet first needed it (a locked keyring).
   */
  keyStore?: 'none' | 'not-answering';
}

/** `GET` and `PATCH /api/fleet/introductions`: whether this FLUJO introduces its machines to each other. */
export interface FleetIntroductionsView {
  /** On by default. Off: this FLUJO neither introduces its machines to each other nor takes introductions from others. */
  enabled: boolean;
}

// ---------- Introductions between machines (peer, scope `manage`) ----------

/** `POST /api/fleet/introductions/invite`: make a one-time invite meant only for `forMachineId`. */
export interface FleetIntroductionInviteRequest {
  forMachineId: string;
  /** Where the introducing FLUJO reaches that machine: hints the new link checks before it uses them. */
  addresses?: string[];
}

/** `POST /api/fleet/introductions/accept`: link with an invite another machine made for this one. */
export interface FleetIntroductionAcceptRequest {
  invite: string;
  /** Other addresses the introducing FLUJO knows for the inviting machine, tried after the invite's own. */
  addresses?: string[];
}

/**
 * What a machine answers an introduction: `invite` carries the invite, `linked` the new link's machine, `already`
 * means the two are linked already, `declined` says why it takes no introduction, and `unreachable` that it could
 * not reach the other machine (with the problem).
 */
export interface FleetIntroductionAnswer {
  outcome: 'invite' | 'linked' | 'already' | 'declined' | 'unreachable';
  invite?: string;
  machineId?: string;
  /**
   * `off`: introductions are switched off there; `removed`: a link between the two was removed by hand, at any time
   * before (until the person links them by hand again); `busy`:
   * earlier introduction invites there are still open (they close within minutes), so the person's own invites keep room.
   */
  reason?: 'off' | 'removed' | 'busy';
  problem?: FleetProblem;
}

/** `POST /api/fleet/introductions/forget`: the introducing FLUJO removed `machineId`; drop the link it introduced. */
export interface FleetIntroductionForgetRequest {
  machineId: string;
  /** The machine was deleted, so there is nobody to tell. */
  gone?: boolean;
}

export interface FleetIntroductionForgetResult {
  forgotten: boolean;
}

// ---------- Owner API (browser → this FLUJO) ----------

export interface FleetInvite {
  code: string;
  inviteLink: string;
  fingerprint: string;
  expiresAt: string;
  /**
   * The address the other machine calls to link, as the invite carries it. Absent when this machine has none yet: the
   * other machine cannot link until this one turns on a way to reach it (home network, Tailscale or a tunnel) and
   * makes a new invite.
   */
  address?: string;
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
  /** `false` leaves out what copied Personas remember. */
  withMemories?: boolean;
  /** The person chose "Replace there": also over keys and passwords that were typed in there. */
  replace?: true;
  /** Set when an agent asks: each `id` may then be a name, and keys leave only after the person's yes in the chat. */
  agent?: FleetAgentCall;
}

/** `POST /api/fleet/machines/copy`: the same for several machines. */
export interface FleetMachinesCopyRequest extends FleetCopyRequest {
  machineIds: string[];
}

/** One line of the answer, sent as soon as that machine is done. */
export interface FleetMachineCopied {
  machineId: string;
  result?: FleetCopyResult;
  /** Nothing could be sent there. */
  problem?: FleetProblem;
}

/** Which run an agent's fleet tool works for (`_meta.flujo.ownerScope`), so its chat can ask the person, and which call of it. */
export interface FleetAgentCall {
  run?: string;
  toolCallId?: string;
}

/** The name of the card that asks the person whether keys may go to another machine, and what it is given. */
export const SEND_KEYS = 'send_keys';
export interface SendKeysQuestion {
  machine: string;
  keys: Array<{ of: string; key: string }>;
}

export type FleetRemoveKind = 'model' | 'mcp-server' | 'flow';
export const FLEET_REMOVE_KINDS: readonly FleetRemoveKind[] = ['model', 'mcp-server', 'flow'];

/** `POST /api/fleet/machines/[machineId]/remove`, passed on to that machine's `POST /api/fleet/remove`. */
export interface FleetRemoveRequest {
  kind: FleetRemoveKind;
  /** Name or id. */
  name: string;
}

export interface FleetRemoveResult {
  kind: FleetRemoveKind;
  id: string;
  name: string;
  /** What uses it there, by name. Those places still name it, and work as before once the deletion is taken back. */
  usedBy: string[];
}

/** `GET /api/fleet/copyable-settings`: the settings of this workspace that can be copied to another machine. */
export interface FleetCopyableSettings {
  /** Storage keys of the allow-listed settings that have a value here, in the order they are offered. */
  settings: string[];
}

/** What the page says about a copied item in the person's language: whose sign-in it uses, or that its key stayed behind. */
export type FleetCopyNote =
  | { code: 'claude-login' | 'codex-login' | 'codex-shared' | 'antigravity-login' }
  | { code: 'key-needed'; values: { place: string } };

export interface FleetCopyResultItem {
  item: FleetCopyItem;
  ok: boolean;
  problem?: FleetProblem;
  /** The item's name for people ("Claude Haiku", "github"). */
  name?: string;
  /** Set when the item was added because a picked item needs it. */
  neededBy?: FleetCopyItem;
  /** Something the person should know, e.g. that a Claude login is their own subscription. */
  notice?: string;
  note?: FleetCopyNote;
  /** Values that were left out (keys without "with secrets", a sign-in), in plain words. */
  leftOut?: string[];
}

export interface FleetCopyResult {
  /** An agent made this copy, and the other machine keeps it in its list of changes, where the person can take it back. */
  listedThere?: true;
  results: FleetCopyResultItem[];
  /** `COPY_PARTIAL` when some items failed; each failed item carries its own problem. */
  problem?: FleetProblem;
}

/** One item on its way to another machine (`POST /api/fleet/receive`). */
export interface FleetTransferItem {
  item: FleetCopyItem;
  name: string;
  /**
   * The record in the sender's own words: a model, a tool server config, a flow, a setting value or a login, or a part
   * of a Persona (`FleetPersonaPart`), whose memories may take several items.
   * Secrets are plain text only when the request was made with secrets, so the receiver encrypts them with its own key.
   */
  data: unknown;
  /** True when `data` holds secrets (a key, a password, a login). The receiver then needs the `logins` scope. */
  carriesSecrets: boolean;
  /** What those secrets are, in plain words ("API key"). */
  secrets?: string[];
  neededBy?: FleetCopyItem;
  notice?: string;
  note?: FleetCopyNote;
  leftOut?: string[];
  /** The person chose "Replace there". A text tells this choice from an earlier one, so a repeated send is no new choice. */
  replace?: true | string;
  /** The name an app had when it last went over: over there it gets its new name instead of standing there twice. */
  formerly?: string;
}

export interface FleetReceiveRequest {
  withSecrets: boolean;
  /** An agent on the sending machine made this copy, so it belongs in the list of changes made by other machines. */
  byAgent?: boolean;
  items: FleetTransferItem[];
}

// ---------- Keeping another machine in step (#1892) ----------

/** What a machine can be kept in step with. Logins follow on their own once copied. */
export const FLEET_KEPT_KINDS = ['model', 'mcp-server', 'flow', 'setting'] as const satisfies readonly FleetCopyItemKind[];
export type FleetKeptKind = (typeof FLEET_KEPT_KINDS)[number];
/** What the things kept in step are in the list of changes. */
export const KEPT_AS = { model: 'model', 'mcp-server': 'app', flow: 'agent', setting: 'setting' } as const satisfies Record<FleetKeptKind, MachineChangeKind>;

/** Tells two states of one item apart. Only the machine that made it can compare it with what it holds now. */
export interface FleetItemFingerprint {
  content: string;
  /** The same with the item's keys and passwords, when they travel too. */
  keys?: string;
}

/**
 * Why an item stays as it is on the other machine: it was there before anything was sent (`different`), or it was
 * changed or deleted there since the last time it was sent.
 */
export type FleetLeftAloneReason = 'different' | 'changed' | 'deleted';

/** One item of `POST /api/fleet/receive/in-step`. */
export interface FleetInStepItem extends FleetTransferItem {
  /** The sender's item now, when it is the one the receiver sends its own changes back to. */
  mine?: FleetItemFingerprint;
  /** The receiver's item after the last time it was sent. Absent when it never was. */
  theirs?: FleetItemFingerprint;
  /** An agent needs it, but its kind is not kept in step: it is only added when it is missing. */
  onlyIfMissing?: boolean;
}

export interface FleetInStepRequest {
  /** The sender's workspace: each one keeps the receiver in step on its own. */
  workspace: string;
  withSecrets: boolean;
  items: FleetInStepItem[];
}

export interface FleetInStepResultItem extends FleetCopyResultItem {
  /** The receiver's item now, when it holds what was sent. */
  now?: FleetItemFingerprint;
  /** The receiver did not hold it before. */
  stored?: boolean;
  leftAlone?: FleetLeftAloneReason;
}

export interface FleetInStepResult {
  results: FleetInStepResultItem[];
}

/** `GET` and `PATCH /api/fleet/machines/[machineId]/in-step`: what of this workspace is kept in step there. */
export interface FleetKeepInStepView {
  kinds: FleetKeptKind[];
  withKeys: boolean;
  /** Something is being compared or sent, or will be within seconds. */
  working: boolean;
  /** Things the other machine does not have yet. */
  waiting: number;
  /** The machine is asleep or cannot be reached; it gets everything once it is back. */
  away: boolean;
  leftAlone: Array<{ item: FleetCopyItem; name: string; why: FleetLeftAloneReason }>;
  failed: Array<{ item: FleetCopyItem; name: string; problem: FleetProblem }>;
  /** Why nothing can be sent right now. */
  problem?: FleetProblem;
}

export interface FleetKeepInStepChange {
  kinds?: FleetKeptKind[];
  withKeys?: boolean;
  /** Things to replace there although they differ. */
  replace?: FleetCopyItem[];
}

/** A login as it travels between linked machines (`codex`: the ChatGPT Codex login FLUJO uses). */
export interface FleetLoginEnvelope {
  login: 'codex';
  /** The auth.json bytes, base64. */
  auth: string;
  /** `last_refresh` inside the login, ISO time. */
  lastRefresh?: string;
}

/** `POST /api/fleet/logins/codex` answer: which side's login is the newest; `login` is sent back when it is the receiver's. */
export interface FleetLoginPushResult {
  kept: 'sent' | 'mine' | 'same';
  login?: FleetLoginEnvelope;
}

/** What one machine offers to its linked machines (names only, no secrets). */
export interface FleetOffers {
  machineId?: string;
  /** `callAs` is the name to use on `/v1/responses` (`model-<name>` or `flow-<name>`). */
  models: Array<{ id: string; name: string; callAs: string; provider?: string; payment?: AiPayment }>;
  agents: Array<{ id: string; name: string; callAs: string; isDefault?: boolean }>;
  /** `wholeComputer`: it reaches every file of that machine. An older machine does not say it. */
  tools: Array<{ name: string; enabled: boolean; wholeComputer?: boolean }>;
}

/** One entry of `GET /api/fleet/linked`. */
export interface LinkedMachine {
  machineId: string;
  name: string;
  /** Set while it cannot be reached. */
  awaySince?: string;
}

/** One machine as fleet tools for agents see it (`GET /api/fleet/directory`). */
export interface FleetDirectoryEntry {
  machineId: string;
  /** The name the Fleet page shows: the one given to the machine here, else the machine's own. */
  name: string;
  kind: FleetMachineKind;
  isThis: boolean;
  state: FleetMachineState;
  lastSeenAt?: string;
  scopesHeld: FleetScope[];
  offers?: FleetOffers;
  problem?: FleetProblem;
  /** What the selected workspace uses of it, also while it is away. */
  usedHere: FleetUsedHere[];
}

export type FleetUseKind = 'model' | 'agent' | 'tool-server';

/** A model, agent or app of another machine that was made usable here. */
export interface FleetUsedHere {
  kind: FleetUseKind;
  /** Its `callAs` in that machine's offers; for an app its name there. */
  id: string;
  /** Its name there. */
  offered: string;
  /** The model id or app name it has here, and what it is called here. */
  localId: string;
  name: string;
}

/** `POST /api/fleet/machines/[machineId]/use`: make another machine's model, agent or tool server usable here. */
export interface FleetUseRequest {
  kind: FleetUseKind;
  /** The id, name or `callAs` name from that machine's offers. */
  id: string;
}

export interface FleetUseResult {
  kind: FleetUseKind;
  machineId: string;
  /** The model id or tool server name created here. */
  localId: string;
  name: string;
  /** True when it already existed here and was brought up to date. */
  updated: boolean;
}

/** `POST /api/fleet/machines/[machineId]/ask`: run an agent or model on another machine and wait for its answer. */
export interface FleetAskRequest {
  agent?: string;
  model?: string;
  message: string;
  conversationId?: string;
  timeoutSeconds?: number;
  /** Set when a tool call of a chat asks. */
  call?: FleetAgentCall;
}

export interface FleetAskResult {
  machineId: string;
  /** The `callAs` name that answered. */
  asked: string;
  answer: string;
  conversationId?: string;
}

export interface FleetTeamMemberRequest {
  name: string;
  role: string;
  model?: string;
  effort?: string;
  machineId?: string;
  instructions?: string;
}

/** `POST /api/fleet/machines/[machineId]/teams`, passed on to that machine's `POST /api/ultrateam`. */
export interface FleetTeamStartRequest {
  goal: string;
  members: FleetTeamMemberRequest[];
  checklist?: string[];
  title?: string;
  conversationId?: string;
  /** A folder of that machine. Left out: none. */
  folder?: string;
}

export interface FleetTeamStartResult {
  machineId: string;
  teamId: string;
  conversationId?: string;
}

/** The changes `PATCH /api/fleet/machines/[machineId]/teams/[teamId]` passes on, with the same bodies as `PATCH /api/ultrateam/[teamId]`. */
export const FLEET_TEAM_CHANGES = ['message', 'add-task', 'change-task', 'pause', 'resume', 'stop', 'add-member', 'set-member', 'replace-member', 'retire-member', 'stop-member'] as const;
export type FleetTeamChange = (typeof FLEET_TEAM_CHANGES)[number];

/**
 * A change to a team on a linked machine. `message` needs `text` and can name a task (`taskId`); `add-task` names the
 * builder in `name`, says what to do in `text`, and may carry a stable `operationId` for a retry; `change-task` changes the task `taskId`: what to do (`text`), what
 * counts as done (`acceptance`), who has it (`name`, null for nobody) or whether it is taken back (`takenBack`); `stop-member` names the member in `member`;
 * `add-member` sends the new builder as `member`; `set-member`, `replace-member` and `retire-member` name it in `name`.
 * `model`, `effort`, `machineId` and `instructions` are as `PATCH /api/ultrateam/[teamId]` takes them (null clears).
 */
export interface FleetTeamChangeRequest {
  action: FleetTeamChange;
  text?: string;
  operationId?: string;
  taskId?: string;
  acceptance?: string;
  takenBack?: boolean;
  member?: string | Partial<FleetTeamMemberRequest>;
  name?: string | null;
  model?: string | null;
  effort?: string | null;
  machineId?: string | null;
  instructions?: string | null;
}

/**
 * Where a cloud machine keeps FLUJO's data while it sleeps (RunPod): `machine-disk` is the machine's own volume disk
 * (made with it, kept on that one computer); `network-volume` is a separate volume in the data center that any
 * computer there can start with. Left out, the provider picks what the size allows (docs/features/fleet.md).
 */
export type FleetMachineStorage = 'machine-disk' | 'network-volume';
export const FLEET_MACHINE_STORAGES: readonly FleetMachineStorage[] = ['machine-disk', 'network-volume'];

export interface FleetCreateMachineRequest {
  provider: FleetProvider;
  accountId: string;
  name: string;
  size: FleetMachineSize;
  region?: string;
  power: FleetPowerMode;
  idleMinutes?: number;
  copy?: FleetCopyRequest;
  storage?: FleetMachineStorage;
}

export type FleetMachineAction =
  | { action: 'wake' }
  | { action: 'sleep' }
  | { action: 'restart' }
  | { action: 'resize'; size: FleetMachineSize }
  | { action: 'set-power'; power: FleetPowerMode; idleMinutes?: number }
  | { action: 'delete' }
  /** Restart the machine on this FLUJO's own version (the official image of the version running here). */
  | { action: 'update' };

export interface FleetToldAction {
  action: FleetMachineAction['action'];
  problem?: FleetProblem;
}

/** The longest any provider takes to start FLUJO; every adapter's `bootTimeoutMs` stays within it. */
export const FLEET_SLOWEST_START_MS = 8 * 60_000;

/**
 * How long FLUJO works on one machine action before it gives up: the provider's start time plus 10 minutes, and for
 * an update 20 more, because the new FLUJO image may be downloaded first. The page waits at least this long.
 */
export function fleetActionLimitMs(action: FleetMachineAction['action'], startMs: number = FLEET_SLOWEST_START_MS): number {
  return startMs + 10 * 60_000 + (action === 'update' ? 20 * 60_000 : 0);
}

export const FLEET_MACHINES_ACTIONS = ['update', 'wake', 'sleep', 'disconnect'] as const;
export type FleetMachinesAction = typeof FLEET_MACHINES_ACTIONS[number];

/** `POST /api/fleet/machines/actions` body. */
export interface FleetMachinesActionRequest {
  machineIds: string[];
  action: FleetMachinesAction;
}

/**
 * One line for each machine; `problem` says why it was not told. All but `disconnect` go on after this answer:
 * `FleetMachineView.told` says how far each machine is and what came of it.
 */
export interface FleetMachinesActionResult {
  results: Array<{ machineId: string; problem?: FleetProblem }>;
}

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
  /** In bytes, when it was asked. Left out by machines on an older FLUJO. */
  memory?: { free: number; total: number };
  models: Array<{ id: string; name: string; provider?: string }>;
  agents: Array<{ id: string; name: string }>;
  tools: Array<{ name: string; tools: number; status?: string }>;
  chats: Array<{ id: string; title: string; updatedAt?: string; running?: boolean }>;
  personas: Array<{ id: string; name: string }>;
  /** Left out by machines on a FLUJO from before meetings were listed. */
  meetings?: Array<{ id: string; title: string; updatedAt?: string; running?: boolean }>;
  /** How many chats and meetings there are besides the newest ones listed here. */
  older?: { chats: number; meetings: number };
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
export interface FleetLocalDescription extends SignedFleetMachineCard, FleetLocalBusyState {
  /** Chats or agent runs are working in any workspace, or one of this machine's Ultrateams is (`isFleetMachineBusy`). */
  busy: boolean;
  /** `tools` counts tool servers. */
  counts: FleetResourceCounts;
  resources: FleetRemoteResources;
  swarms: FleetSwarmSummary[];
  /** FLUJO there could not save something for lack of room, and there is still none. */
  diskFull?: true;
  /** Chats at work go on by themselves after this FLUJO restarts, as its owner chose. Older FLUJOs do not say. */
  goesOnAfterRestart?: boolean;
  /** When a linked machine last used this one (status reads excluded). */
  lastFleetCallAt?: string;
  /** Parts that could not be read; everything else is still filled in. */
  problems?: FleetProblem[];
  /** Parts that take long to read: they show their last known value until the read ends. */
  stillReading?: string[];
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

function encodeBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * The one way an invite link is written, by `POST /api/fleet/invites` and by Fleet itself when it links a cloud
 * machine it made: `flujo-fleet:1:<base64url(json{address?, machineId, code})>`. `parseFleetInviteLink` reads it.
 */
export function buildFleetInviteLink(payload: FleetInvitePayload): string {
  const content: FleetInvitePayload = {
    ...(payload.address ? { address: payload.address } : {}),
    machineId: payload.machineId,
    code: payload.code,
  };
  return `${FLEET_INVITE_PREFIX}${encodeBase64Url(JSON.stringify(content))}`;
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
  /** The workspace of an Ultrateam (`FleetSwarmSummary.workspace`); without it every workspace there is searched. */
  workspace?: string;
}

/** `POST /api/fleet/swarms/[swarmId]/action` answer. */
export interface FleetSwarmActionResult {
  ok: true;
  swarmId: string;
  machineId: string;
  action: FleetSwarmAction;
  /** The swarm's state after the change (an Ultrateam's `status`), when the host says it. */
  status?: string;
  /** A FACTORY fleet takes the change about once a minute: the request it was filed as. */
  factoryRequestId?: string;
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
  /** How long the caller waits for the answer to start, in ms; a relay waits as long. */
  timeoutMs?: number;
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
  /** With `problem`: the call never left the machine that answered (a relay could not pass it on). */
  undelivered?: boolean;
}

// ---------- Cloud machines and provider accounts (#1885, #1886) ----------

/** The CPU sizes every provider offers. */
export type FleetCpuSizePresetId = 'small' | 'medium' | 'large';
/** `gpu`: a machine with a graphics card (RunPod), which can keep its data on its own disk. */
export type FleetSizePresetId = FleetCpuSizePresetId | 'gpu';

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
  /** True while chats, agent runs or swarms are working on that machine (every workspace). */
  busy?: boolean;
  /** Older machines answered counts here; newer ones answer `counts` and list the resources here. */
  resources?: Partial<FleetResourceCounts> | Partial<FleetRemoteResources>;
  counts?: Partial<FleetResourceCounts>;
  swarms?: Array<Pick<FleetSwarmSummary, 'status'> & Partial<Pick<FleetSwarmSummary, 'kind'>>>;
}

/** Swarm states that mean work is going on: Ultrateam `working`, and what other or older hosts say for it. */
const WORKING_SWARM = /^(working|running|starting)$/i;

/**
 * Whether a machine is working, read from its `GET /api/fleet/local/describe` answer. A machine that says `busy`
 * is believed; for an older one, running chats or one of its own working swarms count. FACTORY fleets run on
 * FACTORY's servers, so they never keep a FLUJO machine awake.
 */
export function isFleetMachineBusy(state: FleetLocalBusyState): boolean {
  if (typeof state.busy === 'boolean') return state.busy;
  if ((state.counts?.runningChats ?? 0) > 0) return true;
  const resources: Record<string, unknown> = { ...(state.resources ?? {}) };
  if (typeof resources.runningChats === 'number' && resources.runningChats > 0) return true;
  if (Array.isArray(resources.chats) && resources.chats.some(chat => Boolean(chat && typeof chat === 'object' && (chat as { running?: unknown }).running))) return true;
  return (state.swarms ?? []).some(swarm => swarm.kind !== 'factory-fleet' && WORKING_SWARM.test(swarm.status));
}

/** `POST /api/fleet/machines/[machineId]/actions`: where the machine stands after the action. */
export interface FleetMachineActionResult {
  machineId: string;
  state: FleetMachineState;
  address?: string;
}
