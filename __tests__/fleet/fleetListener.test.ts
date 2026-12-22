import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { answerHeaders, forwardedRequestHeaders, headRecord, networkAddresses, startProtocolListener, type ProtocolListener } from '@/backend/services/fleet/listener';
import { PULL_HEADER, PullSessions, pullingFetch } from '@/backend/services/fleet/pull';
import { FRAMED_MARK, PROBLEM_MARK, PROTOCOL_ANSWER_HEADERS, RPC_MARK, UNDELIVERED_MARK } from '@/backend/services/fleet/wire';
import { waitUntil } from '../helpers/waitFor';

/** Headers a protocol route of FLUJO answers with on purpose, for the caller to read. */
const PROTOCOL_ANSWER_ONES: Array<[string, string]> = [
  ['content-type', 'application/json'], ['cache-control', 'no-store'], ['x-accel-buffering', 'no'],
  [RPC_MARK, 'rpc-1'], [FRAMED_MARK, '1'], [PROBLEM_MARK, 'INVALID_REQUEST'], [UNDELIVERED_MARK, '1'],
];
/**
 * Headers FLUJO's server adds to the same answers for this computer alone: the first four are on every protocol answer
 * of a running FLUJO (its browser permission for its own screen and Next.js's router hints); the rest must never leave.
 */
const THIS_COMPUTER_ONLY: Array<[string, string]> = [
  ['access-control-allow-origin', 'http://localhost:4200'], ['access-control-allow-methods', 'GET, OPTIONS'],
  ['access-control-allow-headers', '*'], ['vary', 'Origin, rsc, next-router-state-tree'],
  ['set-cookie', 'flujo_owner_session=only-for-this-screen; HttpOnly'], ['server-timing', 'disk;dur=3'],
  ['x-flujo-owner-gate', '1'], ['x-powered-by', 'Next.js'], ['x-flujo-fleet-pull-id', 'not-from-the-listener'],
  ['constructor', 'planted'],
];

/** A stand-in for this FLUJO's own server: what the listener forwards to. */
let origin: http.Server;
let originUrl: string;
let listener: ProtocolListener;
let listenerUrl: string;
const seen: Array<{ path: string; headers: http.IncomingHttpHeaders; body: string }> = [];
let release: () => void = () => undefined;
let closedEarly = 0;

function held(): Promise<void> {
  return new Promise(resolve => { release = resolve; });
}

beforeAll(async () => {
  origin = http.createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += String(chunk); });
    request.on('end', () => {
      seen.push({ path: request.url ?? '', headers: request.headers, body });
      const url = new URL(request.url ?? '/', 'http://origin');
      if (url.pathname === '/api/fleet/protocol/card') {
        const card = JSON.stringify({ card: { name: 'origin' }, challenge: url.searchParams.get('challenge') });
        if (/gzip/.test(String(request.headers['accept-encoding']))) {
          response.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' });
          response.end(gzipSync(card));
          return;
        }
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(card);
        return;
      }
      if (url.pathname === '/api/fleet/protocol/reply') {
        response.writeHead(200, [...PROTOCOL_ANSWER_ONES, ...THIS_COMPUTER_ONLY].flat());
        response.end('{}');
        return;
      }
      if (url.pathname === '/api/fleet/protocol/rpc') {
        const second = held();
        response.writeHead(200, { 'content-type': 'text/event-stream', [RPC_MARK]: '1' });
        response.flushHeaders();
        response.write(`data: first ${body}\n\n`);
        response.on('close', () => { if (!response.writableFinished) closedEarly += 1; });
        void second.then(() => {
          response.write('data: second\n\n');
          response.end();
        });
        return;
      }
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end('<html>the whole FLUJO screen</html>');
    });
  });
  await new Promise<void>(resolve => origin.listen(0, '127.0.0.1', resolve));
  originUrl = `http://127.0.0.1:${(origin.address() as AddressInfo).port}`;
  listener = await startProtocolListener({ host: '127.0.0.1', ports: [], origin: () => originUrl });
  listenerUrl = `http://127.0.0.1:${listener.port}`;
});

afterAll(async () => {
  release();
  await listener.close();
  await new Promise<void>(resolve => origin.close(() => resolve()));
});

beforeEach(() => {
  seen.length = 0;
});

/** Sends `path` exactly as written, without the client tidying it into a URL first. */
function rawRequest(port: number, path: string, method = 'GET'): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, path, method }, answer => {
      let body = '';
      answer.on('data', chunk => { body += String(chunk); });
      answer.on('end', () => resolve({ status: answer.statusCode ?? 0, headers: answer.headers, body }));
    });
    request.on('error', reject);
    request.end();
  });
}

describe('protocol-only listener', () => {
  it('forwards fleet protocol calls to this FLUJO and drops headers from outside', async () => {
    const response = await fetch(`${listenerUrl}/api/fleet/protocol/card?challenge=abc`, {
      headers: { 'x-flujo-fleet-internal': 'stolen', 'x-forwarded-for': '1.2.3.4', cookie: 'session=1', authorization: 'Bearer x' },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ card: { name: 'origin' }, challenge: 'abc' });
    const [call] = seen;
    expect(call.headers.host).toBe(new URL(originUrl).host);
    expect(call.headers['x-flujo-fleet-internal']).toBeUndefined();
    expect(call.headers['x-forwarded-for']).toBeUndefined();
    expect(call.headers.cookie).toBeUndefined();
    expect(call.headers.authorization).toBeUndefined();
  });

  it.each([
    ['GET', '/'],
    ['GET', '/api/fleet'],
    ['GET', '/api/env'],
    ['GET', '/_next/static/app.js'],
    ['GET', '/api/fleet/protocolx'],
    ['PUT', '/api/fleet/protocol/rpc'],
    ['GET', '/api/fleet/protocol/../../api/env'],
  ])('answers 404 to %s %s and never forwards it', async (method, path) => {
    const response = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const request = http.request(`${listenerUrl}${path}`, { method }, answer => {
        let body = '';
        answer.on('data', chunk => { body += String(chunk); });
        answer.on('end', () => resolve({ status: answer.statusCode ?? 0, body }));
      });
      request.on('error', reject);
      request.end();
    });
    expect(response.status).toBe(404);
    expect(response.body).not.toContain('FLUJO screen');
    expect(seen).toEqual([]);
  });

  it('never sends a call to another host, port or protocol, whatever the path says', async () => {
    let elsewhereHits = 0;
    const elsewhere = http.createServer((_request, response) => {
      elsewhereHits += 1;
      response.end('elsewhere');
    });
    await new Promise<void>(resolve => elsewhere.listen(0, '127.0.0.1', resolve));
    const away = `127.0.0.1:${(elsewhere.address() as AddressInfo).port}`;
    try {
      const refused = [
        `//${away}/x`,
        `/\\${away}/x`,
        '/api/fleet/protocol/../../x',
        '/api/fleet/protocol/card/../../../x',
        `/api/fleet/protocol/..%2f..%2f${away}`,
        `http://${away}/x`,
      ];
      for (const path of refused) {
        const answer = await rawRequest(listener.port, path);
        expect([path, answer.status]).toEqual([path, 404]);
      }
      expect(seen).toEqual([]);
      const kept = [`http://${away}`, `https://${away}`, `//${away}`, `/\\${away}`].map(prefix => `${prefix}/api/fleet/protocol/card?challenge=abs`);
      for (const path of kept) {
        const answer = await rawRequest(listener.port, path);
        expect(answer.status).toBe(200);
        expect(JSON.parse(answer.body)).toEqual({ card: { name: 'origin' }, challenge: 'abs' });
      }
      expect(seen.map(call => [call.path, call.headers.host])).toEqual(kept.map(() => ['/api/fleet/protocol/card?challenge=abs', new URL(originUrl).host]));
      expect(elsewhereHits).toBe(0);
    } finally {
      await new Promise<void>(resolve => elsewhere.close(() => resolve()));
    }
  });

  it('passes on only the headers the fleet protocol reads, so what FLUJO adds for this computer stays here', async () => {
    const answer = await rawRequest(listener.port, '/api/fleet/protocol/reply', 'POST');
    expect(answer.status).toBe(200);
    const framing = new Set(['date', 'connection', 'keep-alive', 'transfer-encoding']);
    const passed = Object.fromEntries(Object.entries(answer.headers).filter(([name]) => !framing.has(name)));
    expect(passed).toEqual(Object.fromEntries(PROTOCOL_ANSWER_ONES));
  });

  it('builds header records no header name can give another prototype, whatever object the headers arrive in', () => {
    // Node's own parser drops a __proto__ header before the listener sees it, so only a parsed object can carry one.
    const planted = JSON.parse('{"__proto__": ["planted"], "constructor": "planted", "x-kept": "yes", "content-type": "text/plain"}') as http.IncomingHttpHeaders;
    const forwarded = forwardedRequestHeaders(planted, 'flujo.local');
    expect(Object.getPrototypeOf(forwarded)).toBe(Object.prototype);
    expect(Object.keys(forwarded).sort()).toEqual(['content-type', 'host', 'x-kept']);
    const head = headRecord(planted);
    expect(Object.getPrototypeOf(head)).toBe(Object.prototype);
    expect(head).toEqual({ 'content-type': 'text/plain' });
    expect(answerHeaders(planted)).toEqual(['content-type', 'text/plain']);
  });

  it('streams answers both ways as they are produced', async () => {
    const response = await fetch(`${listenerUrl}/api/fleet/protocol/rpc`, { method: 'POST', body: 'hello' });
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    expect(response.headers.get(RPC_MARK)).toBe('1');
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    expect((await reader.read()).value).toBe('data: first hello\n\n');
    release();
    let rest = '';
    for (let next = await reader.read(); !next.done; next = await reader.read()) rest += next.value;
    expect(rest).toBe('data: second\n\n');
  });

  it('answers 502 without the fleet marks when this FLUJO does not answer, so the caller tries another route', async () => {
    const dead = await startProtocolListener({ host: '127.0.0.1', ports: [], origin: () => 'http://127.0.0.1:9' });
    try {
      const response = await fetch(`http://127.0.0.1:${dead.port}/api/fleet/protocol/card`);
      expect(response.status).toBe(502);
      expect(response.headers.get(PROBLEM_MARK)).toBeNull();
      expect(response.headers.get(RPC_MARK)).toBeNull();
      expect(response.headers.get(UNDELIVERED_MARK)).toBe('1');
      expect(await response.json()).toEqual({ error: 'FLUJO on this computer did not answer.' });
    } finally {
      await dead.close();
    }
  });

  it('tells the caller only that FLUJO did not answer and hands the real reason to this computer', async () => {
    const failures: Error[] = [];
    const dead = await startProtocolListener({ host: '127.0.0.1', ports: [], origin: () => 'http://127.0.0.1:9', onCallFailed: error => failures.push(error) });
    try {
      const response = await fetch(`http://127.0.0.1:${dead.port}/api/fleet/protocol/card`);
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({ error: 'FLUJO on this computer did not answer.' });
      expect(text).not.toMatch(/ECONNREFUSED|127\.0\.0\.1:9/);
      expect(failures).toHaveLength(1);
      expect(failures[0]).toMatchObject({ code: 'ECONNREFUSED' });
    } finally {
      await dead.close();
    }
  });

  it('hands the reason to this computer when reading the origin fails, and never to the caller', async () => {
    const failures: Error[] = [];
    const broken = await startProtocolListener({
      host: '127.0.0.1', ports: [], origin: () => { throw new Error('origin file unreadable at C:/secret/path'); }, onCallFailed: error => failures.push(error),
    });
    try {
      const response = await fetch(`http://127.0.0.1:${broken.port}/api/fleet/protocol/card`);
      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({ error: 'FLUJO on this computer did not answer.' });
      expect(failures.map(error => error.message)).toEqual(['origin file unreadable at C:/secret/path']);
    } finally {
      await broken.close();
    }
  });

  it('reports nothing when the caller left before this FLUJO answered', async () => {
    const failures: Error[] = [];
    let arrived = 0;
    let open = 0;
    const silent = http.createServer(() => { arrived += 1; });
    silent.on('connection', socket => {
      open += 1;
      socket.on('close', () => { open -= 1; });
    });
    await new Promise<void>(resolve => silent.listen(0, '127.0.0.1', resolve));
    const quiet = await startProtocolListener({
      host: '127.0.0.1', ports: [], origin: () => `http://127.0.0.1:${(silent.address() as AddressInfo).port}`, onCallFailed: error => failures.push(error),
    });
    try {
      const leaving = new AbortController();
      const call = fetch(`http://127.0.0.1:${quiet.port}/api/fleet/protocol/card`, { signal: leaving.signal });
      await waitUntil(() => arrived === 1, { waitingFor: 'the call to reach FLUJO', timeoutMs: 10_000 });
      leaving.abort();
      await expect(call).rejects.toThrow();
      await waitUntil(() => open === 0, { waitingFor: 'the listener to drop its call to FLUJO', timeoutMs: 10_000 });
      expect(failures).toEqual([]);
    } finally {
      await quiet.close();
      silent.closeAllConnections();
      await new Promise<void>(resolve => silent.close(() => resolve()));
    }
  });

  it('keeps the port it was given when it is free and moves on when another program has it', async () => {
    const taken = await startProtocolListener({ host: '127.0.0.1', ports: [listener.port], origin: () => originUrl });
    try {
      expect(taken.port).not.toBe(listener.port);
    } finally {
      await taken.close();
    }
  });
});

describe('reading streams through a tunnel that holds every answer', () => {
  /** Like a Cloudflare quick tunnel: reaches the listener, but hands out each body only once it is complete. */
  const buffering = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const response = await fetch(`${listenerUrl}${url.pathname}${url.search}`, init);
    const body = await response.arrayBuffer();
    return new Response(body, { status: response.status, headers: response.headers });
  }) as typeof fetch;

  it('hands out each piece while the answer is still being produced', async () => {
    const fetcher = pullingFetch(buffering);
    const response = await fetcher('https://quick-tunnel.trycloudflare.com/api/fleet/protocol/rpc', { method: 'POST', body: 'piece' });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    expect(response.headers.get(RPC_MARK)).toBe('1');
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    expect((await reader.read()).value).toBe('data: first piece\n\n');
    release();
    let rest = '';
    for (let next = await reader.read(); !next.done; next = await reader.read()) rest += next.value;
    expect(rest).toBe('data: second\n\n');
    expect(seen.find(call => call.path === '/api/fleet/protocol/rpc')?.headers[PULL_HEADER]).toBeUndefined();
  });

  it('reads an answer this FLUJO would compress (Next.js compresses when asked) as plain text', async () => {
    const fetcher = pullingFetch(buffering);
    const response = await fetcher('https://quick-tunnel.trycloudflare.com/api/fleet/protocol/card?challenge=abc', { headers: { 'accept-encoding': 'gzip' } });
    expect(await response.json()).toEqual({ card: { name: 'origin' }, challenge: 'abc' });
    expect(seen.find(call => call.path.startsWith('/api/fleet/protocol/card?challenge=abc'))?.headers['accept-encoding']).toBe('identity');
  });

  it('hands a pulled answer only the headers the fleet protocol reads', async () => {
    const response = await pullingFetch(buffering)('https://quick-tunnel.trycloudflare.com/api/fleet/protocol/reply', { method: 'POST', body: '{}' });
    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toEqual(Object.fromEntries(PROTOCOL_ANSWER_ONES));
  });

  it('stops the answer on this FLUJO when the caller stops reading', async () => {
    const before = closedEarly;
    const fetcher = pullingFetch(buffering);
    const response = await fetcher('https://quick-tunnel.trycloudflare.com/api/fleet/protocol/rpc', { method: 'POST', body: 'stop' });
    const reader = response.body!.getReader();
    await reader.read();
    await reader.cancel();
    await waitUntil(() => closedEarly > before, { waitingFor: 'this FLUJO to see the answer stopped', timeoutMs: 5_000 });
    expect(closedEarly).toBe(before + 1);
    expect(listener.pulls.size).toBe(0);
    release();
  });

  it('passes calls to other addresses through untouched', async () => {
    const plain = jest.fn(async () => new Response('plain')) as unknown as typeof fetch;
    const response = await pullingFetch(plain)('https://b.fleet.test/api/fleet/protocol/card');
    expect(await response.text()).toBe('plain');
    expect((plain as unknown as jest.Mock).mock.calls[0][1]?.headers).toBeUndefined();
  });
});

describe('held answers', () => {
  it('confirms pieces by offset, so asking twice for the same piece is safe', async () => {
    const sessions = new PullSessions();
    const id = sessions.open(() => undefined);
    sessions.head(id, { status: 200, headers: { 'content-type': 'text/plain' } });
    sessions.data(id, Buffer.from('abc'), () => undefined);
    const first = await sessions.take(id, 0, 10);
    expect(first?.head?.status).toBe(200);
    expect(first?.bytes.toString()).toBe('abc');
    const again = await sessions.take(id, 0, 10);
    expect(again?.bytes.toString()).toBe('abc');
    sessions.data(id, Buffer.from('def'), () => undefined);
    sessions.end(id);
    const last = await sessions.take(id, 3, 10);
    expect(last).toMatchObject({ offset: 3, done: true });
    expect(last?.bytes.toString()).toBe('def');
    expect(sessions.size).toBe(0);
    expect(await sessions.take(id, 6, 10)).toBeNull();
  });

  it('stops answers nobody asked for in a minute', () => {
    let now = 0;
    const sessions = new PullSessions(() => now);
    const abort = jest.fn();
    sessions.open(abort);
    now = 61_000;
    sessions.sweep();
    expect(abort).toHaveBeenCalledTimes(1);
    expect(sessions.size).toBe(0);
  });

  it('pauses the producer when the caller falls far behind and resumes once it caught up', async () => {
    const sessions = new PullSessions();
    const id = sessions.open(() => undefined);
    sessions.head(id, { status: 200, headers: {} });
    const resume = jest.fn();
    const big = Buffer.alloc(5 * 1024 * 1024);
    expect(sessions.data(id, big, resume)).toBe(true);
    expect(sessions.data(id, big, resume)).toBe(false);
    await sessions.take(id, 0, 10);
    await sessions.take(id, big.byteLength * 2, 10);
    expect(resume).toHaveBeenCalledTimes(1);
  });
});

describe('home-network addresses', () => {
  const entry = (address: string, family: 'IPv4' | 'IPv6', internal = false) => ({ address, family, internal, netmask: '', mac: '', cidr: null });
  type Interfaces = NodeJS.Dict<import('node:os').NetworkInterfaceInfo[]>;

  it('offers the private IPv4 addresses of interfaces that are up, and nothing else', () => {
    const addresses = networkAddresses(4210, {
      lo: [entry('127.0.0.1', 'IPv4', true)],
      eth0: [entry('192.168.1.20', 'IPv4'), entry('fe80::1', 'IPv6')],
      wifi: [entry('10.0.0.7', 'IPv4')],
      docker: [entry('172.17.0.1', 'IPv4')],
      tailscale: [entry('100.101.102.103', 'IPv4')],
      linkLocal: [entry('169.254.10.10', 'IPv4')],
      wan: [entry('203.0.113.9', 'IPv4')],
    } as unknown as Interfaces);
    expect(addresses).toEqual(['http://10.0.0.7:4210', 'http://192.168.1.20:4210']);
  });

  it('leaves out switches that reach only this computer\'s own virtual machines, and puts other virtual switches last', () => {
    const windows = {
      'vEthernet (Default Switch)': [entry('172.27.192.1', 'IPv4')],
      'vEthernet (WSL (Hyper-V firewall))': [entry('192.168.96.1', 'IPv4')],
      'vEthernet (Office switch)': [entry('10.10.0.4', 'IPv4')],
      WLAN: [entry('192.168.1.141', 'IPv4')],
      'VMware Network Adapter VMnet8': [entry('192.168.200.1', 'IPv4')],
    } as unknown as Interfaces;
    expect(networkAddresses(4210, windows)).toEqual(['http://192.168.1.141:4210', 'http://10.10.0.4:4210']);
    const onlyVirtual = { 'vEthernet (WSL)': [entry('192.168.96.1', 'IPv4')], docker0: [entry('172.17.0.1', 'IPv4')] } as unknown as Interfaces;
    expect(networkAddresses(4210, onlyVirtual)).toEqual(['http://172.17.0.1:4210', 'http://192.168.96.1:4210']);
  });
});
