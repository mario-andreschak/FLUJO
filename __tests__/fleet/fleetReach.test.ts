let mockInner = new Set<string>();
jest.mock('@/utils/containerNetwork', () => ({ innerInterfaces: async () => mockInner }));
jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));

import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import type { AddressInfo } from 'node:net';
import { setNoticeTransportForTests } from '@/backend/services/fleet/addressNotices';
import { setEncryptedSetAddresses } from '@/backend/services/fleet/advertised';
import { FleetError } from '@/backend/services/fleet/errors';
import { getThisMachine } from '@/backend/services/fleet/identity';
import { handleCard } from '@/backend/services/fleet/protocol';
import { applyReach, changeReachSettings, reachView, setReachDepsForTests, startReach, stopReach } from '@/backend/services/fleet/reach';
import { parseReachPatch, readReach } from '@/backend/services/fleet/reachStore';
import { fleetFile, fleetSavesSettled } from '@/backend/services/fleet/store';
import { isRunning } from '../helpers/isRunning';
import { waitUntil } from '../helpers/waitFor';
import { makeMachine, removeMachines, SEAL_SECRET, type TestMachine } from './fleetMachines';
import { makeFakePrograms, type FakePrograms } from './fleetTunnelPrograms';

let machine: TestMachine;
let fake: FakePrograms;
let origin: http.Server;
let originUrl: string;

async function codeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof FleetError) return error.problem.code;
    throw error;
  }
  return 'OK';
}

beforeAll(async () => {
  process.env.FLUJO_FLEET_SEAL_SECRET = SEAL_SECRET;
  machine = await makeMachine('reach');
  fake = await makeFakePrograms();
  origin = http.createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ path: request.url }));
  });
  await new Promise<void>(resolve => origin.listen(0, '127.0.0.1', resolve));
  originUrl = `http://127.0.0.1:${(origin.address() as AddressInfo).port}`;
  setReachDepsForTests({
    tailscale: fake.tailscale,
    spawner: fake.cloudflared,
    findCloudflared: async () => 'cloudflared',
    origin: () => originUrl,
    ports: [],
  });
  await fake.setCloudflared({ names: ['reach-test-name'] });
});

afterAll(async () => {
  await machine.run(() => stopReach());
  setReachDepsForTests(undefined);
  await new Promise<void>(resolve => origin.close(() => resolve()));
  await fake.remove();
  delete process.env.FLUJO_FLEET_SEAL_SECRET;
  await fleetSavesSettled();
  await removeMachines();
});

describe('reach settings', () => {
  it('offers no address of its own inside Docker, and says that somebody has to set the one to use', async () => {
    mockInner = new Set(Object.keys(os.networkInterfaces()));
    try {
      const view = await machine.run(() => changeReachSettings({ network: true }));
      expect(view).toMatchObject({ listener: { state: 'on', reach: 'network' }, addresses: [], isInsideContainer: true });
      process.env.FLUJO_FLEET_PUBLIC_URL = 'http://192.168.1.20:4210';
      const set = await machine.run(() => reachView());
      expect(set.addresses).toEqual([{ address: 'http://192.168.1.20:4210', kind: 'network', source: 'setting' }]);
      expect(set.isInsideContainer).toBeUndefined();
    } finally {
      delete process.env.FLUJO_FLEET_PUBLIC_URL;
      mockInner = new Set();
      await machine.run(() => changeReachSettings({ network: false }));
      await fs.rm(await machine.run(async () => fleetFile('reach.json')), { force: true });
    }
  });

  it('starts nothing until a setting asks for it', async () => {
    const view = await machine.run(() => reachView());
    expect(view.settings).toEqual({ network: false, tailscale: false, cloudflare: { enabled: false, mode: 'quick', tokenSaved: false } });
    expect(view.listener.state).toBe('off');
    expect(view.addresses).toEqual([]);
  });

  it('opens a quick tunnel to the protocol-only listener and puts its address on the card', async () => {
    const view = await machine.run(() => changeReachSettings({ cloudflare: { enabled: true } }));
    expect(view.listener).toMatchObject({ state: 'on', reach: 'loopback' });
    const port = view.listener.port!;
    expect((await machine.run(readReach)).port).toBe(port);
    await waitUntil(async () => (await machine.run(() => reachView())).cloudflare.state === 'on', { waitingFor: 'the tunnel', timeoutMs: 10_000 });
    const after = await machine.run(() => reachView());
    expect(after.cloudflare).toMatchObject({ address: 'https://reach-test-name.trycloudflare.com', buffered: true });
    expect(after.addresses).toContainEqual({ address: 'https://reach-test-name.trycloudflare.com', kind: 'public', source: 'cloudflare' });
    expect((await machine.run(getThisMachine)).card.addresses).toContain('https://reach-test-name.trycloudflare.com');
    const [start] = (await fake.cloudflaredState()).starts;
    expect(start.args).toEqual(['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`]);
    const forwarded = await fetch(`http://127.0.0.1:${port}/api/fleet/protocol/card`);
    expect(await forwarded.json()).toEqual({ path: '/api/fleet/protocol/card' });
    expect((await fetch(`http://127.0.0.1:${port}/api/fleet`)).status).toBe(404);
  });

  it('writes why a call through the listener failed to this computer\'s log, and tells the caller only that FLUJO did not answer', async () => {
    const port = (await machine.run(() => reachView())).listener.port!;
    const working = originUrl;
    const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    originUrl = 'http://127.0.0.1:9';
    try {
      const answer = await fetch(`http://127.0.0.1:${port}/api/fleet/protocol/card`);
      expect(answer.status).toBe(502);
      expect(await answer.json()).toEqual({ error: 'FLUJO on this computer did not answer.' });
      const lines = logged.mock.calls.map(call => String(call[0])).filter(line => line.includes('A fleet call through the listener failed on this computer'));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('ECONNREFUSED');
    } finally {
      originUrl = working;
      logged.mockRestore();
    }
  });

  it('shares the listener over Tailscale and removes only its own entry when turned off', async () => {
    const view = await machine.run(() => changeReachSettings({ tailscale: true }));
    const target = `http://127.0.0.1:${view.listener.port}`;
    expect(view.tailscale).toMatchObject({ state: 'on', address: 'https://box.tail1234.ts.net', dnsName: 'box.tail1234.ts.net' });
    expect((await fake.tailscaleState()).serve).toEqual({ 443: target });
    expect((await machine.run(readReach)).tailscaleServe).toEqual({ httpsPort: 443, target });
    expect((await machine.run(getThisMachine)).card.addresses).toContain('https://box.tail1234.ts.net');
    const off = await machine.run(() => changeReachSettings({ tailscale: false }));
    expect(off.tailscale.state).toBe('off');
    expect((await fake.tailscaleState()).serve).toEqual({});
    expect((await machine.run(readReach)).tailscaleServe).toBeUndefined();
    expect((await machine.run(getThisMachine)).card.addresses).not.toContain('https://box.tail1234.ts.net');
  });

  it('keeps sharing over Tailscale when a later check cannot read what Tailscale shares', async () => {
    const view = await machine.run(() => changeReachSettings({ tailscale: true }));
    const target = `http://127.0.0.1:${view.listener.port}`;
    await fake.setTailscale({ serve: { 443: target }, serveStatusFails: true });
    await machine.run(() => applyReach(true));
    const after = await machine.run(() => reachView());
    expect(after.tailscale).toMatchObject({ state: 'on', address: 'https://box.tail1234.ts.net', problem: { code: 'PEER_UNREACHABLE' } });
    expect((await machine.run(getThisMachine)).card.addresses).toContain('https://box.tail1234.ts.net');
    expect((await fake.tailscaleState()).serve).toEqual({ 443: target });
    await fake.setTailscale({ serve: { 443: target } });
    expect((await machine.run(() => changeReachSettings({ tailscale: false }))).tailscale.state).toBe('off');
    expect((await fake.tailscaleState()).serve).toEqual({});
  });

  it('needs the token and host name for a named tunnel, and never shows the token', async () => {
    expect(await codeOf(machine.run(() => changeReachSettings({ cloudflare: { mode: 'named' } })))).toBe('INVALID_REQUEST');
    const view = await machine.run(() => changeReachSettings({ cloudflare: { mode: 'named', hostname: 'flujo.example.com', token: 'token-123' } }));
    expect(view.settings.cloudflare).toMatchObject({ mode: 'named', hostname: 'flujo.example.com', tokenSaved: true });
    expect(JSON.stringify(view)).not.toContain('token-123');
    expect(JSON.stringify(await machine.run(readReach))).not.toContain('token-123');
    await waitUntil(async () => (await machine.run(() => reachView())).cloudflare.address === 'https://flujo.example.com', { waitingFor: 'the named tunnel', timeoutMs: 10_000 });
    expect((await fake.cloudflaredState()).starts.at(-1)).toMatchObject({ args: ['tunnel', '--no-autoupdate', 'run'], token: true });
  });

  it('stops cloudflared and the listener when nothing needs them', async () => {
    const pids = (await fake.cloudflaredState()).starts.map(start => start.pid);
    const view = await machine.run(() => changeReachSettings({ cloudflare: { enabled: false } }));
    expect(view.cloudflare.state).toBe('off');
    expect(view.listener.state).toBe('off');
    expect(view.addresses).toEqual([]);
    await waitUntil(() => pids.every(pid => !isRunning(pid)), { waitingFor: 'cloudflared to stop', timeoutMs: 10_000 });
  });

  it('offers the address that was set as http:// encrypted as soon as the home network is on, and right after a restart', async () => {
    process.env.FLUJO_FLEET_PUBLIC_URL = 'http://192.168.77.7:4210';
    machine.run(() => setNoticeTransportForTests((async (input: string) => {
      if ((await reachView()).listener.state !== 'on') throw new TypeError('fetch failed');
      return handleCard(new Request(input));
    }) as typeof fetch));
    const isOffered = async () => (await machine.run(getThisMachine)).card.encryptedAddresses?.includes('https://192.168.77.7:4210') ?? false;
    try {
      expect(await isOffered()).toBe(false);
      await machine.run(() => changeReachSettings({ network: true }));
      await waitUntil(isOffered, { waitingFor: 'the encrypted address after the home network was turned on' });

      await machine.run(async () => {
        await stopReach();
        setEncryptedSetAddresses([]);
      });
      expect(await isOffered()).toBe(false);
      await machine.run(() => startReach());
      await waitUntil(isOffered, { waitingFor: 'the encrypted address after a restart' });
      await machine.run(() => changeReachSettings({ network: false }));
    } finally {
      delete process.env.FLUJO_FLEET_PUBLIC_URL;
      machine.run(() => setNoticeTransportForTests(undefined));
    }
  });

  it('says what is wrong with a change in plain words', () => {
    expect(() => parseReachPatch({ firewall: true })).toThrow('is not a reach setting');
    expect(() => parseReachPatch({ network: 'yes' })).toThrow('on (true) or off (false)');
    expect(() => parseReachPatch({ cloudflare: { hostname: 'not a host' } })).toThrow('host name');
    expect(parseReachPatch({ cloudflare: { hostname: 'https://Flujo.Example.com/' } })).toEqual({ cloudflare: { hostname: 'flujo.example.com' } });
  });
});
