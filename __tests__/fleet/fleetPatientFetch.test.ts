/**
 * Fleet calls wait as long as their caller says (#1894): the transport of every fleet call, and of the call a
 * machine makes to itself to answer one, has no fixed limit on when an answer must start or how long it may pause.
 * Plain fetch gives up after five minutes, so long thinking turns on another machine always failed.
 */

jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));
jest.mock('@/backend/services/fleet/patientFetch', () => ({
  ...jest.requireActual('@/backend/services/fleet/patientFetch'),
  patientFetch: jest.fn(async () => {
    throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
  }),
}));

import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';
import type { FleetLinkRecord } from '@/shared/types/fleet';
import { fleetFetch } from '@/backend/services/fleet/client';
import { lastTaskOfMachineAt } from '@/backend/services/fleet/activity';
import { answerStartsWithinMs, runFleetRpc } from '@/backend/services/fleet/dispatch';
import type { FleetError } from '@/backend/services/fleet/errors';
import { getThisMachine } from '@/backend/services/fleet/identity';
import { mutateLinks } from '@/backend/services/fleet/linkStore';
import { forgetVerifiedLocalOrigin } from '@/backend/services/fleet/localOrigin';
import { patientFetch } from '@/backend/services/fleet/patientFetch';
import { handleCard } from '@/backend/services/fleet/protocol';
import { fleetSavesSettled } from '@/backend/services/fleet/store';
import { CARD_PATH } from '@/backend/services/fleet/wire';
import { makeMachine, removeMachines, SEAL_SECRET, type TestMachine } from './fleetMachines';

const real = jest.requireActual<typeof import('@/backend/services/fleet/patientFetch')>('@/backend/services/fleet/patientFetch');
const LOOPBACK = 'http://127.0.0.1:4997';
const PEER = 'm_' + 'p'.repeat(26);
const PEER_ADDRESS = 'https://peer.fleet.test';
/** Longer than the shortest limit undici can keep (its timers tick about once a second). */
const ANSWER_PAUSE_MS = 1500;

let server: http.Server;
let url: string;
let machine: TestMachine;

beforeAll(async () => {
  process.env.FLUJO_FLEET_SEAL_SECRET = SEAL_SECRET;
  process.env.__NEXT_PRIVATE_ORIGIN = LOOPBACK;
  server = http.createServer((_request, response) => {
    setTimeout(() => {
      response.writeHead(200, { 'content-type': 'text/plain', 'set-cookie': ['a=1', 'b=2'] });
      response.write('first ');
      setTimeout(() => response.end('second'), ANSWER_PAUSE_MS);
    }, ANSWER_PAUSE_MS);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  machine = await makeMachine('patient');
});

afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  forgetVerifiedLocalOrigin();
  delete process.env.FLUJO_FLEET_SEAL_SECRET;
  delete process.env.__NEXT_PRIVATE_ORIGIN;
  await fleetSavesSettled();
  await removeMachines();
});

describe('the patient transport', () => {
  it('waits for an answer that starts late and pauses, where a transport with a limit gives up', async () => {
    const limited = new Agent({ headersTimeout: 200, bodyTimeout: 200 });
    try {
      await expect(undiciFetch(url, { dispatcher: limited })).rejects.toThrow();
    } finally {
      await limited.close();
    }
    const response = await real.patientFetch(url, { cache: 'no-store', redirect: 'manual' });
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
    expect(await response.text()).toBe('first second');
    expect(real.PATIENT_TIMEOUTS).toEqual({ headersTimeout: 0, bodyTimeout: 0 });
  });

  it('gives up soon where no computer takes the connection, but not on one whose FLUJO is slow to agree on the encryption', async () => {
    const busy = net.createServer();
    await new Promise<void>(resolve => busy.listen(0, '127.0.0.1', resolve));
    const taken = new Promise<net.Socket>(resolve => busy.once('connection', resolve));
    const connect = net.connect;
    const nobody = new net.Socket();
    jest.spyOn(net, 'connect').mockImplementation(((options: net.TcpNetConnectOpts) => (options.host === '10.255.255.1' ? nobody : connect(options))) as typeof net.connect);
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate', 'Date', 'performance'] });
    try {
      const settled: string[] = [];
      const ask = (name: string, address: string) => real.patientFetch(address).then(() => settled.push(name), (error: Error) => settled.push(`${name}: ${(error.cause as { code?: string }).code}`));
      const asked = [ask('nobody', 'http://10.255.255.1:4210/'), ask('busy', `https://127.0.0.1:${(busy.address() as AddressInfo).port}/`)];
      const socket = await taken;
      await jest.advanceTimersByTimeAsync(real.CONNECT_MS);
      await asked[0];
      expect(settled).toEqual(['nobody: UND_ERR_CONNECT_TIMEOUT']);
      socket.destroy();
      await asked[1];
    } finally {
      jest.useRealTimers();
      jest.mocked(net.connect).mockRestore();
      busy.close();
    }
  });
});

describe('fleet calls use it', () => {
  it('for calls to another machine', async () => {
    const me = (await machine.run(getThisMachine)).card;
    const link: FleetLinkRecord = {
      machineId: PEER, card: { ...me, machineId: PEER, addresses: [PEER_ADDRESS] }, scopesGranted: [], scopesHeld: ['models'],
      pairedAt: new Date().toISOString(),
    };
    await machine.run(() => mutateLinks(links => ({ links: [...links, link], result: undefined })));
    await machine.run(() => fleetFetch(PEER, '/v1/models', { method: 'POST', body: '{}' })).catch(() => undefined);
    expect(jest.mocked(patientFetch).mock.calls.map(([input]) => String(input))).toContainEqual(expect.stringContaining(`${PEER_ADDRESS}/api/fleet/protocol/card`));
  });

  it('for the call a machine makes to itself to answer one', async () => {
    jest.mocked(patientFetch).mockClear();
    const me = (await machine.run(getThisMachine)).card;
    const caller: FleetLinkRecord = { machineId: PEER, card: { ...me, machineId: PEER }, scopesGranted: ['models'], scopesHeld: [], pairedAt: new Date().toISOString() };
    await machine.run(() => runFleetRpc({ id: 'patient-1', method: 'GET', path: '/v1/models', headers: {} }, caller, new AbortController().signal, {
      onUnlinkNotice: async () => undefined, onRelink: async () => [],
    })).catch(() => undefined);
    expect(jest.mocked(patientFetch).mock.calls.map(([input]) => String(input))).toContain(`${LOOPBACK}/api/fleet/protocol/card`);
  });
});

describe('the call a machine makes to itself to answer one', () => {
  it('counts as a task from its start to its end when it lets this machine do something, and not when it only reads', async () => {
    const me = (await machine.run(getThisMachine)).card;
    const caller: FleetLinkRecord = { machineId: PEER, card: { ...me, machineId: PEER }, scopesGranted: ['models'], scopesHeld: [], pairedAt: new Date().toISOString() };
    let answer: (response: Response) => void = () => undefined;
    let reached: () => void = () => undefined;
    const started = new Promise<void>(resolve => { reached = resolve; });
    const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === CARD_PATH) return machine.run(() => handleCard(new Request(url)));
      return init?.method === 'GET' ? new Response('{}') : new Promise<Response>(resolve => { answer = resolve; reached(); });
    }) as typeof fetch;
    const call = (method: string, path: string) => machine.run(() => runFleetRpc({ id: `task-${method}`, method, path, headers: {} }, caller, new AbortController().signal, {
      onUnlinkNotice: async () => undefined, onRelink: async () => [], fetcher,
    }));
    const lastTask = (now: number) => machine.run(async () => lastTaskOfMachineAt(now));
    const inTwoHours = Date.now() + 2 * 60 * 60_000;

    await call('GET', '/v1/models');
    expect(await lastTask(inTwoHours)).toBeNull();
    const asked = call('POST', '/v1/responses');
    expect(await lastTask(inTwoHours)).toBe(inTwoHours);
    await started;
    answer(new Response('{}'));
    await asked;
    expect(await lastTask(inTwoHours)).toBeLessThan(inTwoHours);
  });

  it('stops once the machine that asked has stopped waiting, so the open line it came through is not held until a restart', async () => {
    const me = (await machine.run(getThisMachine)).card;
    const caller: FleetLinkRecord = { machineId: PEER, card: { ...me, machineId: PEER }, scopesGranted: ['models'], scopesHeld: [], pairedAt: new Date().toISOString() };
    let reached: () => void = () => undefined;
    const started = new Promise<void>(resolve => { reached = resolve; });
    const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === CARD_PATH) return machine.run(() => handleCard(new Request(url)));
      reached();
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError')));
      });
    }) as typeof fetch;
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate', 'Date'] });
    try {
      // eslint-disable-next-line flujo/test-waits-without-times -- stopping once the caller's timeoutMs expires is what is tested here
      const outcome = machine.run(() => runFleetRpc({ id: 'never-starts', method: 'GET', path: '/v1/models', headers: {}, timeoutMs: 1000 }, caller, new AbortController().signal, {
        onUnlinkNotice: async () => undefined, onRelink: async () => [], fetcher,
      })).catch((caught: unknown) => caught);
      await started;
      // eslint-disable-next-line flujo/test-waits-without-times -- advancing fake timers past the caller's timeoutMs is what is tested here
      await jest.advanceTimersByTimeAsync(answerStartsWithinMs({ timeoutMs: 1000 }));
      expect(((await outcome) as FleetError).problem.code).toBe('PEER_TIMEOUT');
    } finally {
      jest.useRealTimers();
    }
  });
});
