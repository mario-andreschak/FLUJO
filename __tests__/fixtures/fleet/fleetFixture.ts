// A whole fleet for page tests and screenshots: seven machines across every kind of place, three swarms,
// sleeping and failed machines, an account the provider refused and a cloud machine being set up.
// Only erasable TypeScript here, so the screenshot script can load it with plain Node.
import type { A2APeerView } from '@/shared/types/a2a';
import type {
  FleetControlState,
  FleetCopyResult,
  FleetCreationStep,
  FleetDirectoryEntry,
  FleetEvent,
  FleetInvite,
  FleetLinkPreview,
  FleetLinkResult,
  FleetMachineControl,
  FleetMachineCreationView,
  FleetMachineSize,
  FleetMachinesInfo,
  FleetMachineView,
  FleetModalProfileOffer,
  FleetOverview,
  FleetProblem,
  FleetProviderAccountView,
  FleetReachView,
  FleetRemoteResources,
  FleetScope,
  FleetSizePreset,
  FleetSwarmSummary,
  MachineChangeDetail,
} from '@/shared/types/fleet';

/** A machine id the way FLUJO makes them: `m_` and 26 base32 letters. */
function fixtureId(word: string): string {
  return `m_${word.repeat(26).slice(0, 26)}`;
}

export const IDS = {
  studio: fixtureId('studio'),
  laptop: fixtureId('laptop'),
  home: fixtureId('homeserver'),
  docker: fixtureId('docker'),
  modal: fixtureId('modal'),
  runpod: fixtureId('runpod'),
  flyEdge: fixtureId('flyedge'),
  flyBackup: fixtureId('flybackup'),
  office: fixtureId('office'),
};

const GB = 1024 ** 3;
const IMAGE = 'ghcr.io/mario-andreschak/flujo:3.51.0';
const ALL_SCOPES: FleetScope[] = ['read', 'chat', 'models', 'tools', 'manage', 'operate', 'logins', 'impersonate'];
const CONTROLS: FleetMachineControl[] = ['open', 'wake', 'sleep', 'restart', 'update', 'resize', 'set-power', 'copy', 'rename', 'unlink', 'delete'];

function controls(overrides: Partial<Record<FleetMachineControl, FleetControlState>> = {}): Record<FleetMachineControl, FleetControlState> {
  const all = Object.fromEntries(CONTROLS.map((name) => [name, { available: true }])) as Record<FleetMachineControl, FleetControlState>;
  return { ...all, ...overrides };
}

const notManaged: FleetControlState = { available: false, why: 'This machine was started by hand, so FLUJO can’t change its size or power.', reason: 'not-managed' };

function base64Url(text: string): string {
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export const FIXTURE_INVITE_PAYLOAD = { address: 'https://studio.example.test:4200', machineId: IDS.studio, code: 'k7Qm2xPz9vLr' };
export const FIXTURE_INVITE_LINK = `flujo-fleet:1:${base64Url(JSON.stringify(FIXTURE_INVITE_PAYLOAD))}`;
/** An invite made while none of the ways in (home network, Tailscale, tunnel) is on: it carries no address. */
export const FIXTURE_INVITE_LINK_NO_ADDRESS = `flujo-fleet:1:${base64Url(JSON.stringify({ machineId: IDS.studio, code: 'n0Addr3ssYet' }))}`;
/** The same invite once the home network is switched on: it carries this computer's home-network address. */
export const FIXTURE_NETWORK_ADDRESS = 'http://192.168.1.20:4210';
export const FIXTURE_INVITE_LINK_NETWORK = `flujo-fleet:1:${base64Url(JSON.stringify({ address: FIXTURE_NETWORK_ADDRESS, machineId: IDS.studio, code: 'h0meNetw0rk1' }))}`;

const RUNPOD_ASLEEP = 'While asleep only the 10 GB data volume is billed. RunPod shows the exact rate once the machine exists.';
const runpodCpu = (id: FleetSizePreset['id'], size: FleetMachineSize, providerType: string, perHourUsd: number): FleetSizePreset => ({
  id, size, providerType,
  cost: { perHourUsd, sleepingPerMonthUsd: 0.9, note: RUNPOD_ASLEEP, notes: [{ code: 'asleep-volume', gb: 10 }, { code: 'exact-rate-later' }] },
});
const RUNPOD_GPU_SIZE: FleetSizePreset = {
  id: 'gpu', size: { cpus: 2, memoryGb: 8, diskGb: 20, gpu: 'NVIDIA RTX 2000 Ada Generation' }, providerType: 'RTX 2000 Ada',
  cost: {
    sleepingPerMonthUsd: 2,
    note: 'GPU NVIDIA RTX 2000 Ada Generation: RunPod shows the hourly price when the machine is made. While asleep only its 10 GB disk is billed (RunPod charges a stopped machine\'s disk double).',
    notes: [{ code: 'gpu-price-later', gpu: 'NVIDIA RTX 2000 Ada Generation' }, { code: 'asleep-disk-double', gb: 10 }],
  },
};
/** What RunPod offers, as `runpodAdapter.sizes()` answers (checked by `__tests__/fleet/pageFixtureSizes.test.ts`). */
export const RUNPOD_SIZES: FleetSizePreset[] = [
  runpodCpu('small', { cpus: 2, memoryGb: 4, diskGb: 20 }, 'cpu3c × 2 vCPU', 0.06),
  runpodCpu('medium', { cpus: 2, memoryGb: 8, diskGb: 20 }, 'cpu3g × 2 vCPU', 0.08),
  runpodCpu('large', { cpus: 4, memoryGb: 16, diskGb: 40 }, 'cpu3g × 4 vCPU', 0.16),
  RUNPOD_GPU_SIZE,
];

export interface FleetFixture {
  overview: FleetOverview;
  emptyOverview: FleetOverview;
  accounts: FleetProviderAccountView[];
  machinesInfo: FleetMachinesInfo;
  /** RunPod's "With a GPU" size, the one that can keep its data on its own disk. */
  runpodGpuSize: FleetSizePreset;
  /** A Modal machine being made, as `GET /api/fleet/machines` lists it while it runs. */
  building: FleetMachineCreationView;
  resources: FleetRemoteResources;
  /** `GET /api/a2a/peers`: one agent of another program. */
  outsideAgents: A2APeerView[];
  /** `GET /api/fleet/changes/[changeId]`: what work of other machines changed here. */
  changes: MachineChangeDetail[];
  /** `GET /api/fleet/directory`: what each machine shares for "Use here". */
  directory: FleetDirectoryEntry[];
  /** `POST /api/fleet/machines/[id]/copy` with one refused Antigravity sign-in (answered with 207). */
  copyResult: FleetCopyResult;
  invite: FleetInvite;
  /** The same invite before this FLUJO has an address. */
  inviteNoAddress: FleetInvite;
  /** The same invite with the home-network address. */
  inviteNetwork: FleetInvite;
  /** `GET /api/fleet/reach` with the home network off and nothing else on. */
  reach: FleetReachView;
  linkPreview: FleetLinkPreview;
  linkAnswer: FleetLinkResult;
  modalProfile: FleetModalProfileOffer;
  runpodRefusal: FleetProblem;
  /** The `machine.step` events of a creation, up to (and including) `upTo`. */
  createSteps: (creationId: string, upTo: FleetCreationStep) => FleetEvent[];
  linkedMachine: FleetMachineView;
}

export function fleetFixture(now = Date.now()): FleetFixture {
  const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  const later = (minutes: number) => new Date(now + minutes * 60_000).toISOString();

  const runpodBalance: FleetProblem = {
    code: 'PROVIDER_BALANCE_LOW',
    message: 'RunPod GPU can’t start: the RunPod balance is too low.',
    detail: 'RunPod answered 402: {"error":"Insufficient balance to start pod. Current balance: $0.12, needed: $0.79/hr"}',
    action: 'Add credit in RunPod, then press Wake up.',
    href: 'https://www.console.runpod.io/user/billing',
    at: ago(7),
  };
  const runpodRefusal: FleetProblem = {
    code: 'PROVIDER_AUTH_REJECTED',
    message: 'RunPod refused this key.',
    detail: 'RunPod answered 401: {"errors":[{"message":"Unauthorized: invalid API key"}]}',
    action: 'Make a new key with Read/Write access in RunPod and connect it again.',
    href: 'https://www.console.runpod.io/user/settings',
    at: ago(42),
  };

  const thisMachine: FleetMachineView = {
    machineId: IDS.studio,
    name: 'Studio PC',
    kind: 'desktop',
    isThis: true,
    state: 'online',
    route: 'local',
    flujoVersion: '3.51.0',
    platform: 'win32-x64',
    lastSeenAt: ago(0),
    scopesGranted: ALL_SCOPES,
    scopesHeld: ALL_SCOPES,
    resources: { models: 9, agents: 14, tools: 11, chats: 236, runningChats: 1, personas: 4, swarms: 1 },
    swarms: [],
    controls: controls({ rename: { available: true }, open: { available: false, why: 'You are already using this FLUJO.', reason: 'this-flujo' } }),
    fingerprint: 'amber orbit falcon meadow',
  };

  const laptop: FleetMachineView = {
    machineId: IDS.laptop, name: 'Travel laptop', kind: 'desktop', isThis: false, state: 'online', route: 'direct',
    flujoVersion: '3.51.0', platform: 'darwin-arm64', lastSeenAt: ago(1), scopesGranted: ALL_SCOPES, scopesHeld: ALL_SCOPES,
    resources: { models: 5, agents: 6, tools: 7, chats: 88, runningChats: 1, personas: 2, swarms: 1 }, swarms: [],
    controls: controls({ resize: notManaged, 'set-power': notManaged, wake: { available: false, why: 'It is already awake.', reason: 'awake' }, delete: { available: false, why: 'FLUJO can only delete machines it started. Unlink it instead.', reason: 'not-managed' } }),
    fingerprint: 'cedar lantern quartz river',
  };
  const homeServer: FleetMachineView = {
    machineId: IDS.home, name: 'Home server', kind: 'server', isThis: false, state: 'online', route: 'reverse',
    flujoVersion: '3.50.3', homeNetworkNotEncrypted: 'older-version', platform: 'linux-x64', lastSeenAt: ago(2), scopesGranted: ['read', 'chat', 'models', 'tools', 'operate'], scopesHeld: ALL_SCOPES,
    resources: { models: 3, agents: 4, tools: 5, chats: 12, runningChats: 0, personas: 0, swarms: 1 }, swarms: [],
    controls: controls({ resize: notManaged, 'set-power': notManaged, delete: { available: false, why: 'FLUJO can only delete machines it started. Unlink it instead.', reason: 'not-managed' } }),
    fingerprint: 'harbor pepper willow comet',
    routes: [
      { address: 'https://home.example.test', kind: 'public', state: 'verified', ms: 84, checkedAt: ago(3), answeredAt: ago(1) },
      { address: 'http://192.168.1.20:4210', kind: 'network', state: 'mismatch', checkedAt: ago(5), problem: { code: 'PEER_REFUSED', message: 'Another machine answers at http://192.168.1.20:4210.', at: ago(5) } },
      { address: 'http://home-server.tail1234.ts.net:4210', kind: 'tailnet', state: 'unchecked' },
    ],
  };
  const docker: FleetMachineView = {
    machineId: IDS.docker, name: 'Docker sandbox', kind: 'docker', isThis: false, state: 'online', route: 'direct',
    flujoVersion: '3.51.0', platform: 'linux-x64', lastSeenAt: ago(0), scopesGranted: ALL_SCOPES, scopesHeld: ALL_SCOPES,
    managed: { provider: 'docker', accountId: 'acc-docker', providerMachineId: '4f2a9c1e', size: { cpus: 2, memoryGb: 4, diskGb: 20 }, power: 'sleep-when-idle', idleMinutes: 30, image: IMAGE, createdAt: ago(60 * 24 * 3) },
    resources: { models: 2, agents: 3, tools: 4, chats: 5, runningChats: 1, personas: 0, swarms: 0 }, swarms: [],
    controls: controls(), fingerprint: 'pebble violet thunder maple',
  };
  const modal: FleetMachineView = {
    machineId: IDS.modal, name: 'Modal worker', kind: 'modal', isThis: false, state: 'sleeping', route: 'direct',
    flujoVersion: '3.51.0', platform: 'linux-x64', lastSeenAt: ago(95), scopesGranted: ALL_SCOPES, scopesHeld: ALL_SCOPES,
    managed: { provider: 'modal', accountId: 'acc-modal', providerMachineId: 'sb-7Hq2', region: 'us-east', size: { cpus: 4, memoryGb: 8, diskGb: 40 }, power: 'sleep-when-idle', idleMinutes: 15, image: IMAGE, createdAt: ago(60 * 24 * 3) },
    cost: { perHourUsd: 0.19, sleepingPerMonthUsd: 0.4 },
    resources: { models: 4, agents: 5, tools: 6, chats: 21, runningChats: 0, personas: 1, swarms: 0 }, swarms: [],
    controls: controls({ sleep: { available: false, why: 'It is already asleep.', reason: 'not-running' }, restart: { available: false, why: 'Wake it up first.', reason: 'not-running' } }),
    fingerprint: 'tundra saffron beacon otter',
  };
  const runpod: FleetMachineView = {
    machineId: IDS.runpod, name: 'RunPod GPU', kind: 'runpod', isThis: false, state: 'failed', route: 'none',
    flujoVersion: '3.50.3', platform: 'linux-x64', lastSeenAt: ago(180), scopesGranted: ALL_SCOPES, scopesHeld: ALL_SCOPES,
    managed: { provider: 'runpod', accountId: 'acc-runpod', providerMachineId: 'pod-x81', region: 'EU-RO-1', size: { cpus: 8, memoryGb: 32, diskGb: 80, gpu: 'NVIDIA RTX A5000' }, power: 'sleep-when-idle', idleMinutes: 20, image: IMAGE, createdAt: ago(60 * 24 * 3) },
    cost: { perHourUsd: 0.79, sleepingPerMonthUsd: 5.6, note: 'Storage is billed while it is stopped.' },
    swarms: [],
    controls: controls({ open: { available: false, why: 'It isn’t running. Fix the problem above, then wake it up.', reason: 'not-running' }, sleep: { available: false, why: 'It isn’t running.', reason: 'not-running' }, copy: { available: false, why: 'It isn’t running.', reason: 'not-running' } }),
    problem: runpodBalance,
    fingerprint: 'ember glacier sparrow velvet',
  };
  const flyEdge: FleetMachineView = {
    machineId: IDS.flyEdge, name: 'Fly edge', kind: 'fly', isThis: false, state: 'online', route: 'relay',
    flujoVersion: '3.51.0', platform: 'linux-x64', lastSeenAt: ago(0), scopesGranted: ALL_SCOPES, scopesHeld: ALL_SCOPES,
    managed: { provider: 'fly', accountId: 'acc-fly', providerMachineId: 'e2865013', region: 'fra', size: { cpus: 2, memoryGb: 2, diskGb: 10 }, power: 'always-on', idleMinutes: 0, image: IMAGE, createdAt: ago(60 * 24 * 9) },
    cost: { perHourUsd: 0.016, sleepingPerMonthUsd: 1.5 },
    resources: { models: 2, agents: 2, tools: 3, chats: 9, runningChats: 0, personas: 0, swarms: 0 }, swarms: [],
    controls: controls({ wake: { available: false, why: 'It is already awake.', reason: 'awake' } }), fingerprint: 'mosaic juniper harvest lagoon',
  };
  const flyBackup: FleetMachineView = {
    machineId: IDS.flyBackup, name: 'Fly backup', kind: 'fly', isThis: false, state: 'sleeping', route: 'direct',
    flujoVersion: '3.50.3', platform: 'linux-x64', lastSeenAt: ago(60 * 26), scopesGranted: ['read', 'chat'], scopesHeld: ALL_SCOPES,
    managed: { provider: 'fly', accountId: 'acc-fly', providerMachineId: '9185e7b', region: 'ams', size: { cpus: 1, memoryGb: 1, diskGb: 5 }, power: 'sleep-when-idle', idleMinutes: 10, image: IMAGE, createdAt: ago(60 * 24 * 3) },
    cost: { perHourUsd: 0.008, sleepingPerMonthUsd: 0.75 },
    swarms: [],
    controls: controls({
      sleep: { available: false, why: 'It is not running right now.', reason: 'not-running' },
      restart: { available: false, why: 'It is not running right now.', reason: 'not-running' },
    }),
    fingerprint: 'nectar summit falcon tidal',
  };

  const swarms: FleetSwarmSummary[] = [
    {
      swarmId: 'team-relaunch', kind: 'ultrateam', machineId: IDS.studio, title: 'Website relaunch', status: 'running', conversationId: 'conv-relaunch',
      tasks: { open: 6, working: 3, review: 2, done: 11 },
      members: [
        { name: 'Ada', role: 'lead', state: 'working', model: 'Claude Opus', effort: 'high', currentTask: 'Plan the new landing page sections' },
        { name: 'Grace', role: 'builder', state: 'working', model: 'GPT 6.1', effort: 'high', machineId: IDS.laptop, currentTask: 'Build the pricing table' },
        { name: 'Linus', role: 'builder', state: 'waiting', model: 'Qwen 3.5 Coder', machineId: IDS.docker },
        { name: 'Margaret', role: 'reviewer', state: 'idle', model: 'Claude Sonnet' },
        { name: 'Alan', role: 'tester', state: 'working', model: 'GPT 6.1', effort: 'medium', machineId: IDS.flyEdge, currentTask: 'Check the signup form on a phone' },
      ],
    },
    {
      swarmId: 'fleet-nightly', kind: 'factory-fleet', machineId: IDS.home, title: 'Nightly checks', status: 'running',
      tasks: { open: 14, working: 4, review: 1, done: 40 },
      members: [
        { name: 'Operator', role: 'operator', state: 'working', model: 'Claude Sonnet', currentTask: 'Hand out tonight’s checks' },
        { name: 'Scout 1', role: 'scout', state: 'working', model: 'Haiku', currentTask: 'Read new issues' },
        { name: 'Scout 2', role: 'scout', state: 'idle', model: 'Haiku' },
        { name: 'Builder 1', role: 'builder', state: 'working', model: 'GPT 6.1', currentTask: 'Fix flaky test in chat export' },
        { name: 'Builder 2', role: 'builder', state: 'waiting', model: 'GPT 6.1' },
        { name: 'Builder 3', role: 'builder', state: 'paused', model: 'Qwen 3.5 Coder' },
        { name: 'Reviewer', role: 'reviewer', state: 'working', model: 'Claude Opus', currentTask: 'Review #1897' },
        { name: 'Archivist', role: 'archivist', state: 'done', model: 'Haiku' },
      ],
    },
    {
      swarmId: 'team-docs', kind: 'ultrateam', machineId: IDS.laptop, title: 'Docs translation', status: 'paused', conversationId: 'conv-docs',
      tasks: { open: 3, working: 0, review: 1, done: 5 },
      members: [
        { name: 'Babel', role: 'lead', state: 'paused', model: 'Claude Sonnet' },
        { name: 'Lingua', role: 'translator', state: 'failed', model: 'GPT 6.1', machineId: IDS.flyEdge, lastError: 'The model provider stopped answering after 3 tries (rate limit).' },
        { name: 'Proof', role: 'reviewer', state: 'idle', model: 'Haiku' },
      ],
    },
  ];

  const accounts: FleetProviderAccountView[] = [
    { accountId: 'acc-docker', provider: 'docker', label: 'Docker on this PC', status: 'linked', identity: 'Docker Desktop 4.52', checkedAt: ago(3), machines: ['Docker sandbox'] },
    { accountId: 'acc-modal', provider: 'modal', label: 'Modal', status: 'linked', identity: 'workspace studio-lab', balanceUsd: 23.4, checkedAt: ago(12), machines: ['Modal worker'] },
    { accountId: 'acc-runpod', provider: 'runpod', label: 'RunPod', status: 'invalid', checkedAt: ago(42), problem: runpodRefusal, machines: ['RunPod GPU'] },
    { accountId: 'acc-fly', provider: 'fly', label: 'Fly.io personal', status: 'linked', identity: 'personal org', checkedAt: ago(30), machines: ['Fly edge', 'Fly backup'] },
  ];

  const events: FleetEvent[] = [
    { id: 'e1', at: ago(180), machineId: IDS.runpod, kind: 'machine.state', text: 'RunPod GPU stopped.' },
    { id: 'e2', at: ago(95), machineId: IDS.modal, kind: 'machine.state', text: 'Modal worker went to sleep after 15 quiet minutes.' },
    { id: 'e3', at: ago(52), machineId: IDS.flyEdge, kind: 'machine.linked', text: '"Fly edge" was made on Fly.io and is connected.' },
    { id: 'e4', at: ago(31), machineId: IDS.laptop, kind: 'copy', text: 'Copied 3 AI models and 2 apps.' },
    { id: 'e5', at: ago(18), machineId: IDS.home, kind: 'swarm', swarmId: 'fleet-nightly', text: 'Nightly checks started 4 tasks.' },
    { id: 'e6', at: ago(7), machineId: IDS.runpod, kind: 'problem', text: 'RunPod GPU couldn’t start: the balance is too low.', problem: runpodBalance },
    { id: 'e7', at: ago(2), machineId: IDS.laptop, kind: 'swarm', swarmId: 'team-docs', text: 'Docs translation was paused.' },
    { id: 'e8', at: ago(1), machineId: IDS.studio, toMachineId: IDS.laptop, kind: 'rpc', text: 'Chat turn on Travel laptop.' },
  ];

  const machines = [laptop, homeServer, docker, modal, runpod, flyEdge, flyBackup];
  const overview: FleetOverview = { thisMachine, machines, accounts, swarms, events };
  const emptyOverview: FleetOverview = { thisMachine: { ...thisMachine, resources: { models: 9, agents: 14, tools: 11, chats: 236, runningChats: 1, personas: 4, swarms: 0 } }, machines: [], accounts: [], swarms: [], events: [] };

  const machinesInfo: FleetMachinesInfo = {
    creations: [],
    sizes: {
      docker: [
        { id: 'small', size: { cpus: 2, memoryGb: 4, diskGb: 20 }, providerType: 'container', cost: { perHourUsd: 0, note: 'Runs on this computer.' } },
        { id: 'medium', size: { cpus: 4, memoryGb: 8, diskGb: 40 }, providerType: 'container', cost: { perHourUsd: 0, note: 'Runs on this computer.' } },
      ],
      modal: [
        { id: 'small', size: { cpus: 2, memoryGb: 4, diskGb: 20 }, providerType: 'cpu 2 / 4 GiB', cost: { perHourUsd: 0.1, sleepingPerMonthUsd: 0.2 } },
        { id: 'medium', size: { cpus: 4, memoryGb: 8, diskGb: 40 }, providerType: 'cpu 4 / 8 GiB', cost: { perHourUsd: 0.19, sleepingPerMonthUsd: 0.4 } },
        { id: 'large', size: { cpus: 8, memoryGb: 32, diskGb: 80, gpu: 'L4' }, providerType: 'L4', cost: { perHourUsd: 0.98, sleepingPerMonthUsd: 0.8 } },
      ],
      runpod: RUNPOD_SIZES,
      fly: [
        { id: 'small', size: { cpus: 1, memoryGb: 1, diskGb: 5 }, providerType: 'shared-cpu-1x', cost: { perHourUsd: 0.008, sleepingPerMonthUsd: 0.75 } },
        { id: 'medium', size: { cpus: 2, memoryGb: 2, diskGb: 10 }, providerType: 'shared-cpu-2x', cost: { perHourUsd: 0.016, sleepingPerMonthUsd: 1.5 } },
        { id: 'large', size: { cpus: 4, memoryGb: 8, diskGb: 20 }, providerType: 'performance-4x', cost: { perHourUsd: 0.064, sleepingPerMonthUsd: 3 } },
      ],
    },
  };

  const stepTexts: Record<FleetCreationStep, string> = {
    prepare: 'Checking your Modal account',
    create: 'Making the sandbox in Modal',
    boot: 'Waiting for FLUJO 3.51.0 to answer',
    link: 'Linking with Studio PC',
    copy: 'Copying 2 AI models',
    done: '"Modal helper" is ready',
  };
  const stepOrder: FleetCreationStep[] = ['prepare', 'create', 'boot', 'link', 'copy', 'done'];

  const resources: FleetRemoteResources = {
    models: [
      { id: 'mdl-opus', name: 'Claude Opus', provider: 'anthropic' },
      { id: 'mdl-gpt', name: 'GPT 6.1', provider: 'openai' },
      { id: 'mdl-qwen', name: 'Qwen 3.5 Coder (local)', provider: 'ollama' },
    ],
    agents: [{ id: 'flow-research', name: 'Research assistant' }, { id: 'flow-review', name: 'Code reviewer' }],
    tools: [{ name: 'github', tools: 42, status: 'connected' }, { name: 'filesystem', tools: 11, status: 'connected' }, { name: 'browser', tools: 18, status: 'stopped' }],
    chats: [
      { id: 'c1', title: 'Pricing table for the new site', updatedAt: ago(3), running: true },
      { id: 'c2', title: 'Trip planning', updatedAt: ago(60 * 5) },
    ],
    personas: [{ id: 'p1', name: 'Travel planner' }],
    memory: { free: 9 * GB, total: 32 * GB },
    meetings: [{ id: 'mt-1', title: 'Weekly planning', updatedAt: ago(30), running: true }],
  };

  const building: FleetMachineCreationView = {
    creationId: 'cr-modal-helper', provider: 'modal', accountId: 'acc-modal', name: 'Modal helper', state: 'running', step: 'boot',
    startedAt: ago(3), updatedAt: ago(0),
  };

  const outsideAgents: A2APeerView[] = [{
    id: 'peer-papers', name: 'Paper reader', url: 'https://papers.example.test', cardUrl: 'https://papers.example.test/.well-known/agent-card.json',
    endpointUrl: 'https://papers.example.test/a2a', hasAuthToken: true, createdAt: now - 60_000, updatedAt: now - 60_000, lastCheckedAt: now - 60_000,
    card: {
      protocolVersion: '1.0', name: 'Paper reader', description: 'Reads research papers and sums them up.', url: 'https://papers.example.test/a2a', version: '2.1',
      capabilities: { streaming: true }, defaultInputModes: ['text/plain'], defaultOutputModes: ['text/plain'],
      skills: [{ id: 'sum-up', name: 'Sum up a paper', description: 'One page in plain words, with the numbers that matter.', tags: ['papers'] }],
    } as A2APeerView['card'],
  }];

  const changes: MachineChangeDetail[] = [
    {
      id: 'change-planner', revision: 'planner-revision', kind: 'agent', itemId: 'flow-planner', name: 'Trip planner', what: 'changed', by: [{ machineId: IDS.laptop, name: 'Travel laptop', at: now - 40 * 60_000 }],
      values: [{ field: 'description', before: 'Plans a trip.', after: 'Plans a trip and checks the trains.' }], canUndo: true,
    },
    {
      id: 'change-search', revision: 'search-revision', kind: 'app', itemId: 'search', name: 'search', what: 'deleted', by: [{ machineId: IDS.home, name: 'Home server', at: now - 3 * 3_600_000 }],
      values: [], canUndo: true,
    },
  ];

  const directory: FleetDirectoryEntry[] = [
    { machineId: IDS.studio, name: 'Studio PC', kind: 'desktop', isThis: true, state: 'online', scopesHeld: [], usedHere: [] },
    {
      machineId: IDS.laptop, name: 'Travel laptop', kind: 'desktop', isThis: false, state: 'online', lastSeenAt: ago(1), scopesHeld: ALL_SCOPES,
      usedHere: [{ kind: 'tool-server', id: 'github', offered: 'github', localId: 'github-travel-laptop', name: 'github · Travel laptop' }],
      offers: {
        machineId: IDS.laptop,
        models: [
          { id: 'mdl-opus', name: 'Claude Opus', callAs: 'model-Claude Opus', provider: 'anthropic', payment: 'perUse' },
          { id: 'mdl-qwen', name: 'Qwen 3.5 Coder (local)', callAs: 'model-Qwen 3.5 Coder (local)', provider: 'ollama' },
        ],
        agents: [{ id: 'flow-research', name: 'Research assistant', callAs: 'flow-Research assistant', isDefault: true }],
        tools: [{ name: 'github', enabled: true }, { name: 'browser', enabled: false }],
      },
    },
    {
      machineId: IDS.modal, name: 'Modal worker', kind: 'modal', isThis: false, state: 'sleeping', lastSeenAt: ago(95), scopesHeld: ALL_SCOPES, usedHere: [],
    },
  ];

  const copyResult: FleetCopyResult = {
    results: [
      { item: { kind: 'model', id: 'mdl-gpt' }, ok: true, name: 'GPT 6.1' },
      {
        item: { kind: 'mcp-server', id: 'github' }, ok: true, name: 'github', neededBy: { kind: 'flow', id: 'flow-review' },
        leftOut: ['GITHUB_TOKEN (copy with secrets to send it)'],
      },
      {
        item: { kind: 'login', id: 'antigravity' }, ok: false,
        problem: { code: 'LOGIN_NOT_COPYABLE', message: 'Antigravity sign-ins are never copied (Google\'s terms).', action: 'Sign in on that machine.', at: ago(0) },
      },
    ],
    problem: { code: 'COPY_PARTIAL', message: '1 of 3 items could not be copied.', action: 'Each item below says why and what to do.', at: ago(0) },
  };

  const linkedMachine: FleetMachineView = {
    ...laptop, machineId: IDS.office, name: 'Office desktop', state: 'online', route: 'direct', lastSeenAt: ago(0), fingerprint: 'cedar lantern quartz river', resources: undefined,
  };

  return {
    overview,
    emptyOverview,
    accounts,
    machinesInfo,
    runpodGpuSize: RUNPOD_GPU_SIZE,
    building,
    resources,
    outsideAgents,
    changes,
    directory,
    copyResult,
    invite: { code: FIXTURE_INVITE_PAYLOAD.code, inviteLink: FIXTURE_INVITE_LINK, fingerprint: 'cedar lantern quartz river', expiresAt: later(10) },
    inviteNoAddress: { code: 'n0Addr3ssYet', inviteLink: FIXTURE_INVITE_LINK_NO_ADDRESS, fingerprint: 'cedar lantern quartz river', expiresAt: later(10) },
    inviteNetwork: { code: 'h0meNetw0rk1', inviteLink: FIXTURE_INVITE_LINK_NETWORK, fingerprint: 'cedar lantern quartz river', expiresAt: later(10) },
    reach: {
      settings: { network: false, tailscale: false, cloudflare: { enabled: false, mode: 'quick', tokenSaved: false } },
      listener: { state: 'off', port: 4210, reach: 'loopback' },
      tailscale: { state: 'off' },
      cloudflare: { state: 'off', mode: 'quick', buffered: false, restarts: 0 },
      addresses: [],
      pendingNotices: 0,
    },
    linkPreview: { machineId: IDS.office, fingerprint: 'cedar lantern quartz river', name: 'Office desktop', kind: 'desktop', flujoVersion: '3.51.0' },
    linkAnswer: {
      link: {
        machineId: linkedMachine.machineId,
        card: {
          protocol: 1, machineId: linkedMachine.machineId, publicKey: 'b2ZmaWNlLWRlc2t0b3Atc2lnbmluZy1rZXktZml4dHVyZQ', name: linkedMachine.name,
          kind: 'desktop', flujoVersion: '3.51.0', platform: 'win32-x64', addresses: ['https://office.example.test:4200'], issuedAt: ago(0),
        },
        scopesGranted: ALL_SCOPES,
        scopesHeld: ALL_SCOPES,
        pairedAt: ago(0),
      },
      fingerprint: 'amber falcon meadow orbit',
      inviteFingerprint: 'cedar lantern quartz river',
    },
    modalProfile: { available: true, source: 'profile', profile: 'studio-lab', workspace: 'studio-lab' },
    runpodRefusal,
    linkedMachine,
    createSteps: (creationId: string, upTo: FleetCreationStep) => stepOrder.slice(0, stepOrder.indexOf(upTo) + 1).map((step, index) => ({
      id: `${creationId}-${index}`,
      at: ago(0),
      kind: 'machine.step',
      creationId,
      step,
      text: stepTexts[step],
      ...(step === 'done' ? { machineId: linkedMachine.machineId } : {}),
    })),
  };
}
