import {
  cloudflaredMissing, findCloudflared, TunnelSupervisor, tunnelArgs, tunnelBackoffMs, type TunnelStatus,
} from '@/backend/services/fleet/cloudflared';
import {
  parseServeStatus, serveOverTailscale, stopServingOverTailscale, tailscaleStatus, type TailscaleDeps,
} from '@/backend/services/fleet/tailscale';
import { isRunning } from '../helpers/isRunning';
import { waitUntil } from '../helpers/waitFor';
import { makeFakePrograms, type FakePrograms } from './fleetTunnelPrograms';

let fake: FakePrograms;
const TARGET = 'http://127.0.0.1:4210';

beforeAll(async () => {
  fake = await makeFakePrograms();
});

afterAll(async () => {
  await fake.remove();
});

describe('Tailscale (fake tailscale command line)', () => {
  beforeEach(() => fake.setTailscale({}));

  it('says how to get Tailscale when it is not installed', async () => {
    const status = await tailscaleStatus({ ...fake.tailscale, find: async () => null });
    expect(status.state).toBe('not-installed');
    expect(status.state === 'not-installed' && status.problem).toMatchObject({ code: 'PROGRAM_MISSING', href: 'https://tailscale.com/download' });
  });

  it('says when Tailscale is not signed in', async () => {
    await fake.setTailscale({ backend: 'NeedsLogin' });
    const status = await tailscaleStatus(fake.tailscale);
    expect(status.state).toBe('signed-out');
    const served = await serveOverTailscale(TARGET, undefined, fake.tailscale);
    expect(served.ok).toBe(false);
    expect((await fake.tailscaleState()).serve).toEqual({});
  });

  it('points the tailnet HTTPS name at the listener and answers its address', async () => {
    expect(await tailscaleStatus(fake.tailscale)).toMatchObject({ state: 'ready', self: { dnsName: 'box.tail1234.ts.net', httpsReady: true } });
    const served = await serveOverTailscale(TARGET, undefined, fake.tailscale);
    expect(served).toEqual({ ok: true, httpsPort: 443, address: 'https://box.tail1234.ts.net' });
    const state = await fake.tailscaleState();
    expect(state.serve).toEqual({ 443: TARGET });
    expect(state.calls).toContainEqual(['serve', '--bg', '--https=443', TARGET]);
    const again = await serveOverTailscale(TARGET, { httpsPort: 443, target: TARGET }, fake.tailscale);
    expect(again).toMatchObject({ ok: true, httpsPort: 443 });
    expect((await fake.tailscaleState()).calls.filter(call => call[0] === 'serve' && call[1] === '--bg')).toHaveLength(1);
  });

  it('never takes a port the person serves something else on', async () => {
    await fake.setTailscale({ serve: { 443: 'http://127.0.0.1:3000' } });
    const served = await serveOverTailscale(TARGET, undefined, fake.tailscale);
    expect(served).toEqual({ ok: true, httpsPort: 8443, address: 'https://box.tail1234.ts.net:8443' });
    expect((await fake.tailscaleState()).serve).toEqual({ 443: 'http://127.0.0.1:3000', 8443: TARGET });
  });

  it('passes on the link to allow Serve when the tailnet does not allow it yet', async () => {
    await fake.setTailscale({ enableUrl: 'https://login.tailscale.com/f/serve?node=abc123' });
    const served = await serveOverTailscale(TARGET, undefined, fake.tailscale);
    expect(served.ok).toBe(false);
    expect(!served.ok && served.problem).toMatchObject({ code: 'PEER_REFUSED', href: 'https://login.tailscale.com/f/serve?node=abc123' });
  });

  it('removes only the entry FLUJO added', async () => {
    await fake.setTailscale({ serve: { 443: 'http://127.0.0.1:3000', 8443: TARGET } });
    expect(await stopServingOverTailscale(8443, TARGET, fake.tailscale)).toBeNull();
    expect((await fake.tailscaleState()).serve).toEqual({ 443: 'http://127.0.0.1:3000' });
    expect(await stopServingOverTailscale(443, TARGET, fake.tailscale)).toBeNull();
    expect((await fake.tailscaleState()).serve).toEqual({ 443: 'http://127.0.0.1:3000' });
  });

  it('never takes or removes a port when Tailscale does not say what it shares', async () => {
    await fake.setTailscale({ serve: { 443: 'http://127.0.0.1:3000' }, serveStatusFails: true });
    const served = await serveOverTailscale(TARGET, undefined, fake.tailscale);
    expect(served.ok).toBe(false);
    expect(!served.ok && served.problem).toMatchObject({ code: 'PEER_UNREACHABLE', message: expect.stringContaining('changed nothing') });
    expect((await fake.tailscaleState()).serve).toEqual({ 443: 'http://127.0.0.1:3000' });

    await fake.setTailscale({ serve: { 443: TARGET }, serveStatusFails: true });
    expect(await stopServingOverTailscale(443, TARGET, fake.tailscale)).toMatchObject({ code: 'PEER_UNREACHABLE' });
    expect((await fake.tailscaleState()).serve).toEqual({ 443: TARGET });
    expect((await fake.tailscaleState()).calls.some(call => call.at(-1) === 'off')).toBe(false);
  });

  it('keeps using its own entry for the same listener when Tailscale does not say what it shares', async () => {
    await fake.setTailscale({ serve: { 8443: TARGET }, serveStatusFails: true });
    const kept = await serveOverTailscale(TARGET, { httpsPort: 8443, target: TARGET }, fake.tailscale);
    expect(kept).toMatchObject({ ok: true, httpsPort: 8443, address: 'https://box.tail1234.ts.net:8443', problem: { code: 'PEER_UNREACHABLE' } });
    const moved = await serveOverTailscale('http://127.0.0.1:4999', { httpsPort: 8443, target: TARGET }, fake.tailscale);
    expect(moved.ok).toBe(false);
    const state = await fake.tailscaleState();
    expect(state.serve).toEqual({ 8443: TARGET });
    expect(state.calls.some(call => call[0] === 'serve' && call[1] === '--bg')).toBe(false);
  });

  it('removes nothing while Tailscale is not connected, and says it tries again', async () => {
    await fake.setTailscale({ backend: 'Stopped', serve: { 443: TARGET } });
    expect(await stopServingOverTailscale(443, TARGET, fake.tailscale)).toMatchObject({ code: 'PEER_UNREACHABLE', action: expect.stringContaining('tries again') });
    expect((await fake.tailscaleState()).serve).toEqual({ 443: TARGET });
  });

  it('leaves a port alone that serves files or anything else than this FLUJO', async () => {
    const text = JSON.stringify({ TCP: { 443: { HTTPS: true } }, Web: { 'box.ts.net:443': { Handlers: { '/': { Path: '/srv' } } } } });
    expect(parseServeStatus(text, 'box.ts.net')).toEqual([{ httpsPort: 443 }]);
    const calls: string[][] = [];
    const answer = (stdout: string) => ({ code: 0, stdout, stderr: '', timedOut: false });
    const deps: TailscaleDeps = {
      find: async () => 'tailscale',
      run: async (_program, args) => {
        calls.push([...args]);
        if (args[0] === 'status') return answer(JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'box.ts.net.' }, CertDomains: ['box.ts.net'] }));
        return answer(args[1] === 'status' ? text : '');
      },
    };
    expect(await stopServingOverTailscale(443, TARGET, deps)).toBeNull();
    expect(calls.some(call => call.at(-1) === 'off')).toBe(false);
  });

  it('reads what serve shares on each port, and says when the answer cannot be read', () => {
    const text = JSON.stringify({ TCP: { 443: { HTTPS: true }, 22: {} }, Web: { 'box.ts.net:443': { Handlers: { '/': { Proxy: TARGET } } } } });
    expect(parseServeStatus(text, 'box.ts.net')).toEqual([{ httpsPort: 443, target: TARGET }]);
    expect(parseServeStatus('', 'box.ts.net')).toEqual([]);
    expect(parseServeStatus('not json', 'box.ts.net')).toBeNull();
    expect(parseServeStatus('null', 'box.ts.net')).toBeNull();
  });
});

describe('Cloudflare tunnel (fake cloudflared)', () => {
  const statuses: TunnelStatus[] = [];
  let supervisor: TunnelSupervisor | undefined;

  beforeEach(() => {
    statuses.length = 0;
  });

  afterEach(async () => {
    await supervisor?.stop();
    supervisor = undefined;
  });

  it('starts a quick tunnel to the listener and reads its address', async () => {
    await fake.setCloudflared({ names: ['calm-river-glow'] });
    supervisor = new TunnelSupervisor({ mode: 'quick', program: 'cloudflared', port: 4210 }, status => statuses.push(status), fake.cloudflared);
    await waitUntil(() => supervisor!.status().state === 'on', { waitingFor: 'the quick tunnel', timeoutMs: 10_000 });
    expect(supervisor.status()).toMatchObject({ state: 'on', address: 'https://calm-river-glow.trycloudflare.com', restarts: 0 });
    const [start] = (await fake.cloudflaredState()).starts;
    expect(start.args).toEqual(['tunnel', '--no-autoupdate', '--url', 'http://127.0.0.1:4210']);
    expect(start.token).toBe(false);
    await supervisor.stop();
    await waitUntil(() => !isRunning(start.pid), { waitingFor: 'cloudflared to stop', timeoutMs: 10_000 });
    expect(supervisor.status().state).toBe('off');
  });

  it('starts it again after a pause when it stops, with its new address', async () => {
    await fake.setCloudflared({ crashFirst: true, names: ['first-name', 'second-name'] });
    supervisor = new TunnelSupervisor({ mode: 'quick', program: 'cloudflared', port: 4210 }, status => statuses.push(status), fake.cloudflared);
    await waitUntil(() => statuses.some(status => status.state === 'restarting'), { waitingFor: 'the tunnel to stop', timeoutMs: 10_000 });
    const stopped = statuses.find(status => status.state === 'restarting');
    expect(stopped?.problem?.detail).toContain('failed to connect');
    expect(stopped?.address).toBeUndefined();
    await waitUntil(() => supervisor!.status().state === 'on', { waitingFor: 'the restarted tunnel', timeoutMs: 15_000 });
    expect(supervisor.status()).toMatchObject({ address: 'https://second-name.trycloudflare.com', restarts: 1 });
  }, 20_000);

  it('runs a named tunnel with its token in the environment, never on the command line', async () => {
    await fake.setCloudflared({});
    supervisor = new TunnelSupervisor(
      { mode: 'named', program: 'cloudflared', port: 4210, token: 'secret-token-value', hostname: 'flujo.example.com' },
      status => statuses.push(status),
      fake.cloudflared,
    );
    await waitUntil(() => supervisor!.status().state === 'on', { waitingFor: 'the named tunnel', timeoutMs: 10_000 });
    expect(supervisor.status().address).toBe('https://flujo.example.com');
    const [start] = (await fake.cloudflaredState()).starts;
    expect(start).toMatchObject({ args: ['tunnel', '--no-autoupdate', 'run'], token: true });
    expect(JSON.stringify(statuses)).not.toContain('secret-token-value');
  });

  it('says how to install cloudflared when it is missing, without downloading it', async () => {
    expect(await findCloudflared('C:/nowhere/cloudflared.exe', { ...process.env, PATH: '', FLUJO_CLOUDFLARED: '' })).toBeNull();
    const problem = cloudflaredMissing('C:/nowhere/cloudflared.exe');
    expect(problem).toMatchObject({ code: 'PROGRAM_MISSING', href: expect.stringContaining('developers.cloudflare.com') });
    if (process.platform === 'win32') expect(problem.action).toContain('winget install --id Cloudflare.cloudflared');
  });

  it('waits longer after every failure, up to five minutes', () => {
    expect([1, 2, 3, 4].map(tunnelBackoffMs)).toEqual([2_000, 4_000, 8_000, 16_000]);
    expect(tunnelBackoffMs(30)).toBe(300_000);
    expect(tunnelArgs({ mode: 'named', program: 'x', port: 1 })).not.toContain('--url');
  });
});
