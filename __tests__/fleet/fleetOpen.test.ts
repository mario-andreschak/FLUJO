jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));

import http from 'node:http';
import type { FleetScope, SignedFleetMachineCard } from '@/shared/types/fleet';
import type { FleetFetchInit } from '@/backend/services/fleet/client';
import { FleetError } from '@/backend/services/fleet/errors';
import { getThisMachine } from '@/backend/services/fleet/identity';
import { mutateLinks } from '@/backend/services/fleet/linkStore';
import { closeOpenViews, openMachine, setOpenTransportForTests, stripCookieDomain } from '@/backend/services/fleet/open';
import { makeMachine, removeMachines, SEAL_SECRET, type TestMachine } from './fleetMachines';

interface Answer { status: number; headers: http.IncomingHttpHeaders; body: string }

let here: TestMachine;
let other: SignedFleetMachineCard;
const received: Array<{ machineId: string; path: string; init: FleetFetchInit }> = [];
let releaseStream: () => void = () => undefined;

function call(port: number, path: string, options: { host?: string; cookie?: string; method?: string; body?: string; headers?: Record<string, string> } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: '127.0.0.1', port, path, method: options.method ?? 'GET',
      headers: {
        host: options.host ?? `${other.card.machineId}.localhost:${port}`,
        ...(options.cookie ? { cookie: options.cookie } : {}),
        ...options.headers,
      },
    }, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }));
    });
    request.on('error', reject);
    request.end(options.body);
  });
}

async function storeLink(scopesHeld: FleetScope[]): Promise<void> {
  await here.run(() => mutateLinks(() => ({
    links: [{ machineId: other.card.machineId, card: other.card, scopesGranted: [], scopesHeld, pairedAt: new Date().toISOString() }],
    result: undefined,
  })));
}

async function openView(): Promise<{ port: number; ticketPath: string; cookie: string }> {
  const opened = await here.run(() => openMachine(other.card.machineId));
  const url = new URL(opened.url);
  const port = Number(url.port);
  const ticketPath = `${url.pathname}${url.search}`;
  const answer = await call(port, ticketPath);
  expect(answer.status).toBe(200);
  const cookie = String(answer.headers['set-cookie']?.[0] ?? '').split(';')[0];
  return { port, ticketPath, cookie };
}

beforeAll(async () => {
  process.env.FLUJO_FLEET_SEAL_SECRET = SEAL_SECRET;
  const peer = await makeMachine('opened');
  here = await makeMachine('opening');
  other = await peer.run(getThisMachine);
  await here.run(getThisMachine);
  setOpenTransportForTests(async (machineId, path, init) => {
    received.push({ machineId, path, init });
    if (path === '/') {
      const headers = new Headers({ 'content-type': 'text/html' });
      headers.append('set-cookie', 'sid=1; Domain=flujo.example.com; Path=/; HttpOnly');
      headers.append('set-cookie', 'theme=dark; Path=/');
      return new Response('<html><body>the other FLUJO</body></html>', { headers });
    }
    if (path === '/_next/static/app.js') return new Response('console.log(1)', { headers: { 'content-type': 'application/javascript' } });
    if (path === '/api/stream') {
      const encoder = new TextEncoder();
      return new Response(new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(encoder.encode('data: one\n\n'));
          await new Promise<void>(resolve => { releaseStream = resolve; });
          controller.enqueue(encoder.encode('data: two\n\n'));
          controller.close();
        },
      }), { headers: { 'content-type': 'text/event-stream' } });
    }
    if (path === '/api/fail') throw FleetError.of('PEER_UNREACHABLE', 'The other FLUJO cannot be reached right now.');
    return Response.json({ method: init.method, body: init.body ? Buffer.from(init.body).toString('utf8') : null, headers: init.headers });
  });
});

afterAll(async () => {
  setOpenTransportForTests(undefined);
  await closeOpenViews();
  delete process.env.FLUJO_FLEET_SEAL_SECRET;
  await removeMachines();
});

describe('opening another FLUJO', () => {
  it('needs a link that allows it', async () => {
    await here.run(() => mutateLinks(() => ({ links: [], result: undefined })));
    await expect(here.run(() => openMachine(other.card.machineId))).rejects.toMatchObject({ problem: { code: 'NOT_LINKED' } });
    await storeLink(['read']);
    await expect(here.run(() => openMachine(other.card.machineId))).rejects.toMatchObject({ problem: { code: 'SCOPE_DENIED' } });
    await storeLink(['read', 'impersonate']);
  });

  it('answers only as <machineId>.localhost and only with the ticket or its cookie', async () => {
    const opened = await here.run(() => openMachine(other.card.machineId));
    expect(opened.url).toMatch(new RegExp(`^http://${other.card.machineId}\\.localhost:\\d+/\\?fleet-ticket=`));
    const url = new URL(opened.url);
    const port = Number(url.port);
    expect((await call(port, '/', { host: `127.0.0.1:${port}` })).status).toBe(421);
    const noTicket = await call(port, '/', { headers: { 'accept-language': 'de-DE,de;q=0.9' } });
    expect(noTicket.status).toBe(401);
    expect(noTicket.body).toContain('lang="de"');
    const first = await call(port, `${url.pathname}${url.search}`);
    expect(first.status).toBe(200);
    expect(first.headers.location).toBeUndefined();
    expect(first.body).toContain('<meta http-equiv="refresh" content="0; url=/">');
    expect(String(first.headers['set-cookie'])).toMatch(/^flujo_fleet_open=[A-Za-z0-9_-]+; HttpOnly; SameSite=Strict; Path=\/$/);
    expect((await call(port, `${url.pathname}${url.search}`)).status).toBe(401);
  });

  it('opens the page asked for (FleetOpenRequest.path), with the ticket dropped before the page loads', async () => {
    const opened = await here.run(() => openMachine(other.card.machineId, { path: '/chat?conversation=c1&fleet-ticket=planted' }));
    const url = new URL(opened.url);
    expect(url.pathname).toBe('/chat');
    expect(url.searchParams.get('conversation')).toBe('c1');
    expect(url.searchParams.getAll('fleet-ticket')).toHaveLength(1);
    expect(url.searchParams.get('fleet-ticket')).not.toBe('planted');
    const first = await call(Number(url.port), `${url.pathname}${url.search}`);
    expect(first.status).toBe(200);
    expect(first.headers.location).toBeUndefined();
    expect(first.body).toContain('<meta http-equiv="refresh" content="0; url=/chat?conversation=c1">');
    for (const path of ['https://elsewhere.example/', '//elsewhere.example/', '/a\\b', 'chat']) {
      await expect(here.run(() => openMachine(other.card.machineId, { path }))).rejects.toMatchObject({ problem: { code: 'INVALID_REQUEST' } });
    }
  });

  it('never sends the page to another site, whatever path the address carries', async () => {
    const cases: Array<[(search: string) => string, number, string | null]> = [
      [search => `/.//elsewhere.example/x${search}`, 400, null],
      [search => `//elsewhere.example/x${search}`, 200, '/x'],
      [search => `http://elsewhere.example/chat${search}`, 200, '/chat'],
    ];
    for (const [pathWith, status, page] of cases) {
      const url = new URL((await here.run(() => openMachine(other.card.machineId))).url);
      const answer = await call(Number(url.port), pathWith(url.search));
      expect(answer.status).toBe(status);
      expect(answer.headers.location).toBeUndefined();
      if (page) expect(answer.body).not.toContain('elsewhere');
      if (page) expect(answer.body).toContain(`<meta http-equiv="refresh" content="0; url=${page}">`);
      else expect(answer.body).not.toContain('http-equiv="refresh"');
    }
  });

  it('carries pages, assets and API calls to the other FLUJO and keeps its cookies on this host', async () => {
    const { port, cookie } = await openView();
    const page = await call(port, '/', { cookie });
    expect(page.status).toBe(200);
    expect(page.body).toContain('the other FLUJO');
    expect(page.headers['set-cookie']).toEqual(['sid=1; Path=/; HttpOnly', 'theme=dark; Path=/']);
    expect((await call(port, '/_next/static/app.js', { cookie })).body).toBe('console.log(1)');
    const echoed = JSON.parse((await call(port, '/api/echo?x=1', {
      cookie: `${cookie}; sid=1`, method: 'POST', body: '{"a":1}', headers: { 'content-type': 'application/json', 'x-flujo-owner-action': '1' },
    })).body);
    expect(echoed.method).toBe('POST');
    expect(echoed.body).toBe('{"a":1}');
    expect(echoed.headers.cookie).toBe('sid=1');
    expect(echoed.headers.host).toBeUndefined();
    expect(echoed.headers['x-flujo-owner-action']).toBe('1');
    expect(received.at(-1)).toMatchObject({ machineId: other.card.machineId, path: '/api/echo?x=1' });
  });

  it('streams live answers as they come', async () => {
    const { port, cookie } = await openView();
    const chunks: string[] = [];
    await new Promise<void>((resolve, reject) => {
      const request = http.request({ host: '127.0.0.1', port, path: '/api/stream', headers: { host: `${other.card.machineId}.localhost:${port}`, cookie } }, response => {
        response.setEncoding('utf8');
        response.on('data', chunk => {
          chunks.push(chunk);
          if (chunks.length === 1) releaseStream();
        });
        response.on('end', () => resolve());
      });
      request.on('error', reject);
      request.end();
    });
    expect(chunks[0]).toBe('data: one\n\n');
    expect(chunks.join('')).toBe('data: one\n\ndata: two\n\n');
  });

  it('shows the fleet problem when the other FLUJO cannot be reached', async () => {
    const { port, cookie } = await openView();
    const api = await call(port, '/api/fail', { cookie });
    expect(api.status).toBe(502);
    expect(JSON.parse(api.body).problem.code).toBe('PEER_UNREACHABLE');
    const page = await call(port, '/api/fail', { cookie, headers: { accept: 'text/html' } });
    expect(page.body).toContain('The other FLUJO cannot be reached right now.');
  });

  it('says plainly that live connections are not carried', async () => {
    const { port, cookie } = await openView();
    const answer = await call(port, '/_next/webpack-hmr', { cookie, headers: { connection: 'Upgrade', upgrade: 'websocket' } });
    expect(answer.status).toBe(501);
  });

  it('drops the cookie domain', () => {
    expect(stripCookieDomain('a=1; Domain=.example.com; Path=/; Secure')).toBe('a=1; Path=/; Secure');
  });
});
