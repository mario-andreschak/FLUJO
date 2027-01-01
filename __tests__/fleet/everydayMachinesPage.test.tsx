/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
/** The page Machines against a real FLUJO that is linked with another real FLUJO. Only the AI is played. */
import '../../jest.setup.jsdom';
import '../helpers/pageBesideRealServer';
import 'fake-indexeddb/auto';
import React from 'react';
import { act, cleanup, configure, fireEvent, render, screen } from '@testing-library/react';
import { OWNER_ACTION_HEADERS } from '@/frontend/utils/ownerAction';
import type { FleetInvite, FleetLinkResult, FleetOverview } from '@/shared/types/fleet';
import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import type { StorageKey } from '@/shared/types/storage';
import { letTheBrowserMeasure } from '../helpers/browserParts';
import { nodeItself } from '../helpers/nodeParts';
import { RealChatServer } from '../helpers/realChatServer';
import { stubMatchMedia } from '../helpers/scrollStub';
import { waitUntil } from '../helpers/waitFor';
import { currentDataDir, keepAgentsApart, makeMachine, onThisComputer, removeMachines, requestOf, SEAL_SECRET, type TestMachine } from './fleetMachines';
import { connectionRefused, dispatchToMachine } from './machineRoutes';

jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));
jest.mock('@/backend/services/fleet/patientFetch', () => ({
  ...jest.requireActual('@/backend/services/fleet/patientFetch'),
  patientFetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
}));
/** "What happened" is kept once for this process, so the other machine keeps its own to itself. */
jest.mock('@/backend/services/fleet/events', () => {
  const real = jest.requireActual<typeof import('@/backend/services/fleet/events')>('@/backend/services/fleet/events');
  const isHere = () => jest.requireActual<typeof import('./fleetMachines')>('./fleetMachines').currentDataDir() === process.env.FLUJO_DATA_DIR;
  return { ...real, recordFleetEvent: (event: Parameters<typeof real.recordFleetEvent>[0]) => (isHere() ? real.recordFleetEvent(event) : { ...event, id: '', at: '' }) };
});
/** Nothing has a size in jsdom, and the small map never ends with that. */
jest.mock('@xyflow/react', () => ({ ...jest.requireActual('@xyflow/react'), MiniMap: () => null }));

const WORKSPACE = 'default-workspace';
const HERE = 'https://here.fleet.test';
const THERE = 'https://there.fleet.test';
const LAPTOP = 'https://laptop.fleet.test';

let flujo: RealChatServer;
let other: TestMachine;
let laptop: TestMachine;
/** What can be found at which address. */
const machines = new Map<string, TestMachine>();
const away = new Set<string>();
/** What the machines were asked over the network. */
let asked: string[] = [];

/** The network: each machine is found at its address, and what a machine asks of itself stays on it. */
function connectMachines(): void {
  const toThisOne = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const address = new URL(input instanceof Request ? input.url : input, flujo.address);
    if (address.origin === flujo.address && currentDataDir() !== process.env.FLUJO_DATA_DIR) {
      return dispatchToMachine([...machines.values()].find(({ dir }) => dir === currentDataDir())!, WORKSPACE, requestOf(address.href, init));
    }
    const machine = machines.get(address.origin);
    if (machine) {
      asked.push(`${address.href} ${String(init?.body)}`);
      if (away.has(address.origin)) connectionRefused(address.origin);
      return dispatchToMachine(machine, WORKSPACE, requestOf(address.href, init));
    }
    if (address.origin !== HERE) return toThisOne(input, init);
    return onThisComputer(() => toThisOne(new URL(address.pathname + address.search, flujo.address).href, init));
  }) as typeof fetch;
}

/** What a FLUJO does by itself once it runs. */
const startWork = () => flujo.withApps(() => onThisComputer(() => flujo.part<typeof import('@/backend/services/fleet/runtime')>('backend/services/fleet/runtime').startFleetRuntime()));

/** What a person at another machine does with the FLUJO there. */
async function at<Answer>(machine: TestMachine, path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<Answer> {
  const answer = await dispatchToMachine(machine, WORKSPACE, requestOf(`${flujo.address}${path}`, {
    method, headers: OWNER_ACTION_HEADERS, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }));
  if (!answer.ok) throw new Error(`${method} ${path} on ${machine.name}: ${answer.status} ${await answer.text()}`);
  return answer.json() as Promise<Answer>;
}

/** The other machine has the same AI and agent under names of its own, and the apps that come with FLUJO. */
async function furnishOther(): Promise<void> {
  const { runWithWorkspace } = flujo.part<typeof import('@/utils/workspace')>('utils/workspace');
  const { loadItem, saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
  const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
  const { migrateShippedMcpServers } = flujo.part<typeof import('@/backend/services/mcp/shippedServerMigration')>('backend/services/mcp/shippedServerMigration');
  const [ai] = await loadItem<Model[]>('models' as StorageKey, []);
  const agent = await flowService.getFlow('agent');
  await other.run(() => runWithWorkspace(WORKSPACE, async () => {
    await saveItem('models' as StorageKey, [{ ...ai, id: 'big', name: 'Big one' }]);
    await flowService.saveFlow(JSON.parse(JSON.stringify({ ...agent, id: 'writer', name: 'Writer' }).replaceAll('"played"', '"big"')));
    await migrateShippedMcpServers();
  }));
}

beforeAll(async () => {
  // FLUJO answers whenever it is ready, not within an `act`.
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false, Headers: nodeItself().Headers });
  configure({ getElementError: message => new Error(message?.split('\n')[0]) });
  letTheBrowserMeasure();
  stubMatchMedia(() => false);
  process.env.FLUJO_FLEET_SEAL_SECRET = SEAL_SECRET;
  flujo = await RealChatServer.start();
  process.env.__NEXT_PRIVATE_ORIGIN = flujo.address;
  keepAgentsApart();
  other = await makeMachine('other');
  laptop = await makeMachine('laptop');
  machines.set(THERE, other).set(LAPTOP, laptop);
  const { ensureWorkspaceDirs } = flujo.part<typeof import('@/utils/workspace')>('utils/workspace');
  for (const machine of machines.values()) await machine.run(() => ensureWorkspaceDirs(WORKSPACE));
  await furnishOther();
  connectMachines();
  const findAt = (address: string) => flujo.part<typeof import('@/backend/services/fleet/advertised')>('backend/services/fleet/advertised')
    .setAdvertisedAddresses('setting', [address]);
  findAt(HERE);
  for (const [address, machine] of machines) machine.run(() => findAt(address));
  await startWork();
});
afterEach(async () => {
  flujo.ai.finishAll();
  away.clear();
  cleanup();
  window.localStorage.clear();
  for (const { machineId } of await links()) await fetch(`/api/fleet/links/${machineId}`, { method: 'DELETE', headers: OWNER_ACTION_HEADERS });
});
afterAll(async () => {
  const { stopFleetRuntime } = flujo.part<typeof import('@/backend/services/fleet/runtime')>('backend/services/fleet/runtime');
  for (const machine of machines.values()) await machine.run(async () => stopFleetRuntime());
  stopFleetRuntime();
  await flujo.close();
  await removeMachines();
});

const links = async () => ((await (await fetch('/api/fleet/links')).json()) as { links: Array<{ machineId: string }> }).links;

const thisMachine = async () => ((await (await fetch('/api/fleet')).json()) as FleetOverview).thisMachine;

async function open(address = '/fleet'): Promise<void> {
  cleanup();
  window.history.replaceState(null, '', address);
  const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
  const { ThemeProvider } = require('@/frontend/contexts/ThemeContext') as typeof import('@/frontend/contexts/ThemeContext');
  const { ChatStoreProvider } = require('@/frontend/chat/store/react') as typeof import('@/frontend/chat/store/react');
  const { default: MachinesPage } = require('@/frontend/components/Fleet') as typeof import('@/frontend/components/Fleet');
  await act(async () => { render(<I18nProvider><ThemeProvider><ChatStoreProvider><MachinesPage /></ChatStoreProvider></ThemeProvider></I18nProvider>); });
}

async function found<Part>(find: () => Part | null | undefined, what: string): Promise<Part> {
  let part: Part | null | undefined;
  await waitUntil(() => Boolean(part = find()), { waitingFor: what });
  return part!;
}
const roleOf = (role: string, name: string | RegExp) => found(() => screen.queryAllByRole(role, { name })[0], `the ${role} "${name}"`);
const press = async (name: string | RegExp) => { fireEvent.click(await roleOf('button', name)); };
const words = (text: string | RegExp) => found(() => screen.queryAllByText(text)[0], `"${text}"`);
const fieldOf = (name: string | RegExp) => found(() => screen.queryAllByLabelText<HTMLInputElement>(name)[0], `the field "${name}"`);
const fill = async (name: string | RegExp, value: string) => { fireEvent.change(await fieldOf(name), { target: { value } }); };
const tick = async (role: 'checkbox' | 'switch', name: RegExp) => { fireEvent.click(await roleOf(role, name)); };
const choose = async (menu: string, item: string) => { await press(menu); fireEvent.click(await roleOf('menuitem', item)); };
/** Beside the details the list has no room here, as on a phone. */
const backTo = async (row: RegExp) => { await press('Back'); return roleOf('link', row); };
const lineOf = (name: string, line: RegExp) => found(
  () => screen.queryAllByText(name).map(one => one.closest('li')).find(one => line.test(one?.textContent ?? '')), `${name}: ${line}`);

async function bringBack(name: string): Promise<void> {
  await choose('More for this list', 'Recently deleted');
  await found(() => screen.queryByRole('dialog')?.textContent?.startsWith(`Recently deleted${name}`), `${name} as what was deleted last`);
  await press('Restore');
  await press('Close');
}

/** The person leaves the window, or comes back to it. */
function look(isSeen: boolean) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (isSeen ? 'visible' : 'hidden') });
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
}

async function connect(machine: TestMachine, name: string): Promise<void> {
  const { inviteLink, fingerprint } = await at<FleetInvite>(machine, '/api/fleet/invites', {});
  await open('/fleet?add=paste');
  await fill(/Invit/, inviteLink);
  await roleOf('button', 'They match: connect');
  for (const word of fingerprint) expect(screen.getByRole('dialog')).toHaveTextContent(word);
  await fill(/Name/, name);
  await press('They match: connect');
  await words(`${name} is connected.`);
  await roleOf('button', /^Meetings/);
}

it('opens the machine that took the invitation while nobody looked at the page', async () => {
  await open();
  await press('Add a machine');
  await press(/^Invite another computer/);
  await words('Waiting for the other computer…');
  const { value: invite } = await fieldOf('Invite link');
  look(false);
  await at<FleetLinkResult>(other, '/api/fleet/links', { invite });
  look(true);
  await words('Working there');
  expect(window.location.search).toBe(`?machine=${(await links())[0].machineId}`);
});

it('connects by an invitation, gives the machine its name, and says since when it is away', async () => {
  await connect(other, 'Studio PC');
  await waitUntil(async () => (await at<FleetOverview>(other, '/api/fleet')).thisMachine.name === 'Studio PC',
    { waitingFor: 'the other machine to take its name' });
  away.add(THERE);
  await fetch('/api/fleet?refresh=1');
  await words(/^Not reachable since/);
  await words(/1 AI model, 1 agent, and 4 apps · As of/);
  away.clear();
  await press('Try again');
  await words('Ready');
  await words(/^Not reachable from .* to /);
});

it('uses an AI, an agent and an app of another machine here, and asks no other machine for it', async () => {
  await connect(laptop, 'Laptop');
  await connect(other, 'Studio PC');
  asked = [];
  await press('Use here…');
  for (const [name, here] of [['Big one', 'Big one · Studio PC'], ['Writer', 'Writer · Studio PC'], ['Files', 'Files · Studio PC']]) {
    await press(`Use ${name} here`);
    await words(`Used here as “${here}”`);
  }
  expect(asked.some(call => call.startsWith(THERE) && call.includes('/api/fleet/offers'))).toBe(true);
  expect(asked.filter(call => call.includes('/api/fleet/offers') && !call.startsWith(THERE))).toEqual([]);

  await press('Stop using Writer');
  await roleOf('button', 'Use Writer here');
  await press('Undo');
  await words('Used here as “Writer · Studio PC”');
});

it('copies things there, asks before a key leaves, and keeps agents up to date there', async () => {
  await connect(other, 'Studio PC');
  const agentsThere = async () => (await at<Flow[]>(other, '/api/flow')).map(({ name }) => name);
  await choose('More for Studio PC', 'Copy to it');
  await press(/^AI models/);
  await tick('checkbox', /^played/);
  await tick('switch', /^Include keys/);
  await press('Copy 1 item');
  await words('Send keys and passwords to Studio PC?');
  await press('Copy without them');
  await lineOf('played', /Left out: API key.*Copied/);
  await press('Done');

  await press('Choose what is kept up to date');
  await tick('switch', /^Agents/);
  await waitUntil(async () => (await agentsThere()).includes('Agent'), { waitingFor: 'the agent to be there' });
  const agent = await (await fetch('/api/flow/agent')).json() as Flow;
  await fetch('/api/flow/agent', { method: 'PUT', headers: OWNER_ACTION_HEADERS, body: JSON.stringify({ ...agent, name: 'Travel agent' }) });
  await waitUntil(async () => (await agentsThere()).includes('Travel agent'), { waitingFor: 'the change to be there' });
  await words('Up to date there');
});

it('shows what another machine changed here, which the person keeps or takes back', async () => {
  await connect(other, 'Studio PC');
  const { machineId } = await thisMachine();
  fireEvent.click(await backTo(/^This computer/));
  await at(other, `/api/fleet/machines/${machineId}/in-step`, { kinds: ['flow'] }, 'PATCH');
  await press(/^Agent "Writer"/);
  await press('Keep it');
  await words('"Writer" stays as it is.');

  const writer = await at<Flow>(other, '/api/flow/writer');
  await at(other, '/api/flow/writer', JSON.parse(JSON.stringify(writer).replace('You help.', 'You write letters.')), 'PUT');
  await press(/^Agent "Writer".*Changed by Studio PC/);
  await found(() => /Before.*You help\..*Now.*You write letters\./.exec(screen.queryByRole('dialog')?.textContent ?? ''), 'the difference');
  await press('Undo');
  await words('"Writer" is back to how it was.');
  expect(await (await fetch('/api/flow/writer')).text()).toContain('You help.');
});

it('starts a team on another machine, pauses it, and stops it with a way back', async () => {
  await connect(other, 'Studio PC');
  flujo.ai.thinks = true;
  await choose('More for Studio PC', 'Start a team');
  await fill('What should the team achieve?', 'Write the travel guide');
  await press('Start the team');
  await words('Team of 3 on Studio PC');
  await words('The whole job · by Ada');
  await press('Pause');
  await words('Paused');
  await press('Go on');
  await roleOf('button', 'Pause');
  await choose('More options', 'Stop');
  await words('Stopped');
  await press('Undo');
  await roleOf('button', 'Pause');
  await words('Working');
});

it('connects an agent of another program, deletes it, and brings it back', async () => {
  await open();
  await choose('More for this list', 'Connect an agent of another program');
  await fill(/^Address/, flujo.address);
  await press('Add');
  await press('Check now');
  await words('FLUJO answers.');
  await choose('More for FLUJO', 'Delete');
  await press('Close');
  await bringBack('FLUJO');
  await roleOf('link', /^FLUJO/);
});

it('disconnects a machine that is away, tells it when it is back, and connects it again from what was deleted', async () => {
  await connect(other, 'Studio PC');
  away.add(THERE);
  await choose('More for Studio PC', 'Disconnect');
  await press('Close');
  await waitUntil(async () => (await links()).length === 0, { waitingFor: 'the link to end' });
  away.clear();
  const { machineId } = await thisMachine();
  const seen = await at<FleetOverview>(other, '/api/fleet?refresh=1');
  expect(seen.machines.find(machine => machine.machineId === machineId)?.problem?.code).toBe('LINK_REVOKED');
  await bringBack('Studio PC');
  await roleOf('link', /^Studio PC.*Ready/);
});
