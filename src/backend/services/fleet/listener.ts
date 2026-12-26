import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import tls from 'node:tls';
import { isNativeError } from 'node:util/types';
import { isPrivateNetworkHost } from './addressKinds';
import type { MachineCertificate } from './machineCertificate';
import { LONGEST_CALL_MS } from './patientFetch';
import { PULL_HEADER, PULL_PATH, PULL_WAIT_MS, PullSessions, pieceHeaders } from './pull';
import { urlOn } from './targetUrl';
import { fleetProtocolPath, type FleetProtocolPath, PROTOCOL_ANSWER_HEADERS, UNDELIVERED_MARK } from './wire';

/**
 * The protocol-only listener (docs/features/fleet.md, "Routes between machines"): a small HTTP server that answers
 * only `/api/fleet/protocol/*` by passing each request to this FLUJO's own loopback origin, streaming both ways
 * (server-sent events included), and answers everything else 404. Answers keep only the headers the fleet protocol
 * reads (`PROTOCOL_ANSWER_HEADERS`). It listens on every address when the person lets FLUJOs on the home network
 * reach this one, else on 127.0.0.1 only, for Tailscale and the Cloudflare tunnel. The same port takes encrypted
 * calls (TLS with this machine's own key) and, for older FLUJOs and the programs on this computer, plain http.
 */

export const PREFERRED_PORTS = [4210, 4211, 4212, 4213, 4214, 4215, 4216, 4217, 4218, 4219];
const FORWARDED_METHODS = new Set(['GET', 'HEAD', 'POST']);
/** FLUJO may think as long as a fleet call may wait before its answer starts; the caller going away ends it sooner. */
const UPSTREAM_QUIET_MS = LONGEST_CALL_MS;
const REQUEST_ARRIVES_MS = 10 * 60_000;

const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection', 'te', 'trailer',
  'transfer-encoding', 'upgrade', 'host', 'expect',
]);

/** An HTTP header name (RFC 9110 token) that is not also a name objects inherit, such as `__proto__`. */
const HEADER_TOKEN = /^[!#$%&'*+.^_`|~0-9a-z-]+$/;
const INHERITED_NAMES = new Set(Object.getOwnPropertyNames(Object.prototype).map(name => name.toLowerCase()));

/**
 * The headers in `source` that may pass, lower-cased, as name and value pairs. Names come out of the list only after
 * they are checked, and records are built from the pairs with `Object.fromEntries`, so no header name can reach an
 * object's prototype or carry anything but a header name.
 */
function passingHeaders(source: http.IncomingHttpHeaders, passes: (name: string) => boolean): Array<[string, string | string[]]> {
  const pairs: Array<[string, string | string[]]> = [];
  for (const [rawName, value] of Object.entries(source)) {
    const name = rawName.toLowerCase();
    if (value === undefined || !HEADER_TOKEN.test(name) || INHERITED_NAMES.has(name) || HOP_BY_HOP.has(name) || !passes(name)) continue;
    pairs.push([name, value]);
  }
  return pairs;
}

/** Headers from outside that never reach FLUJO: hop-by-hop, forwarding claims and FLUJO's own internal pass. */
export function forwardedRequestHeaders(source: http.IncomingHttpHeaders, upstreamHost: string): http.OutgoingHttpHeaders {
  const pairs = passingHeaders(source, name => !(name === 'forwarded' || name === 'x-real-ip' || name.startsWith('x-forwarded-')
    || name === 'x-flujo-fleet-internal' || name === PULL_HEADER || name.startsWith('x-flujo-owner')
    || name.startsWith('cf-') || name === 'cookie' || name === 'authorization'));
  return { ...Object.fromEntries(pairs), host: upstreamHost };
}

/**
 * The headers of FLUJO's protocol answer that the listener passes on: the ones the fleet protocol reads
 * (`PROTOCOL_ANSWER_HEADERS`), named from that list. The rest, such as the browser permission FLUJO's server adds for
 * this computer's own screen, is not passed on; a call's real answer inside the body keeps its own headers.
 */
function protocolAnswerHeaders(source: http.IncomingHttpHeaders): Array<[string, string | string[]]> {
  return PROTOCOL_ANSWER_HEADERS.flatMap((name): Array<[string, string | string[]]> => {
    const value = source[name];
    return value === undefined ? [] : [[name, value]];
  });
}

/** The answer's headers for `writeHead`, as Node's flat list of names and values. */
export function answerHeaders(source: http.IncomingHttpHeaders): string[] {
  return protocolAnswerHeaders(source).flatMap(([name, value]) => (Array.isArray(value) ? value.flatMap(item => [name, item]) : [name, value]));
}

/** The answer's headers for a pulled answer's first piece (pull.ts), which the caller reads back as they are. */
export function headRecord(source: http.IncomingHttpHeaders): Record<string, string> {
  const pairs = protocolAnswerHeaders(source).filter(([name]) => name !== 'content-length');
  return Object.fromEntries(pairs.map(([name, value]) => [name, Array.isArray(value) ? value.join('\n') : value]));
}

function plain(response: http.ServerResponse, status: number, message: string, extra: Record<string, string> = {}): void {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  const body = JSON.stringify({ error: message });
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body), ...extra });
  response.end(body);
}

/** FLUJO here refused the connection, so the call never reached it and the caller may send even a change elsewhere. */
function neverReachedFlujo(error: Error): boolean {
  return (error as NodeJS.ErrnoException).code === 'ECONNREFUSED';
}

/**
 * Switches that only connect this computer with its own virtual machines and containers (Hyper-V's default switch,
 * WSL, Docker, VirtualBox and VMware host-only networks). Other computers never reach this one there.
 */
const INTERNAL_SWITCH = /^vEthernet \((?:Default Switch|WSL\b.*)\)$|^(?:docker\d*|br-[0-9a-f]+|virbr\d+|veth\w*|vboxnet\d+|vmnet\d+)$|VirtualBox Host-Only|VMware Network Adapter/i;
/** Other Hyper-V switches: an external one carries the computer's real network, so it is kept, after real adapters. */
const OTHER_SWITCH = /^vEthernet \(/i;

function adapterRank(name: string): number {
  if (INTERNAL_SWITCH.test(name)) return 2;
  return OTHER_SWITCH.test(name) ? 1 : 0;
}

/**
 * `http://<address>:<port>` for every private IPv4 address of an interface that is up: real adapters first, then
 * other Hyper-V switches. Switches that reach only this computer's own virtual machines are left out when any other
 * address exists, so other machines do not spend their address checks on them. An address inside a container (`inner`)
 * is never offered.
 */
export function networkAddresses(port: number, inner: ReadonlySet<string> = new Set(), interfaces: ReturnType<typeof os.networkInterfaces> = os.networkInterfaces()): string[] {
  const found: Array<{ address: string; rank: number }> = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    if (inner.has(name)) continue;
    for (const entry of entries ?? []) {
      const family: unknown = entry.family;
      if ((family !== 'IPv4' && family !== 4) || entry.internal || !isPrivateNetworkHost(entry.address)) continue;
      found.push({ address: `http://${entry.address}:${port}`, rank: adapterRank(name) });
    }
  }
  const reachable = found.some(entry => entry.rank < 2) ? found.filter(entry => entry.rank < 2) : found;
  const ordered = reachable.sort((a, b) => a.rank - b.rank || a.address.localeCompare(b.address));
  return [...new Set(ordered.map(entry => entry.address))];
}

export interface ProtocolListenerOptions {
  /** `0.0.0.0` for the home network, `127.0.0.1` when only Tailscale or the tunnel use it. */
  host: '0.0.0.0' | '127.0.0.1';
  /** Ports to try in order; a free one is picked when none of them is. */
  ports: readonly number[];
  /** This FLUJO's own loopback origin, read on every request (it can move when FLUJO restarts on another port). */
  origin: () => string;
  /** What encrypted calls are answered with, read when the first one arrives and again until it can be read. */
  certificate: () => Promise<MachineCertificate>;
  /** The listener itself stopped working. */
  onError?: (error: Error) => void;
  /** One call failed on this computer; its caller got a plain message without the details. */
  onCallFailed?: (error: Error) => void;
}

export interface ProtocolListener {
  readonly port: number;
  readonly host: string;
  readonly pulls: PullSessions;
  readonly listening: boolean;
  close(): Promise<void>;
}

const PROBE_MS = 1_000;
/** What a caller on another computer learns when this FLUJO fails; the reason goes to `onCallFailed` on this computer. */
const DID_NOT_ANSWER = 'FLUJO on this computer did not answer.';
const STOPPED_ANSWERING = 'FLUJO on this computer stopped answering partway.';
const COULD_NOT_ANSWER = 'FLUJO on this computer could not answer this call.';

/**
 * Whether another program already answers on 127.0.0.1:`port` (on loopback or on every address). Binding next to it
 * could take its loopback calls on some systems, so such a port is skipped. Connecting asks no firewall question.
 */
function somethingListens(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = net.connect({ port, host: '127.0.0.1' });
    const done = (answer: boolean) => {
      socket.destroy();
      resolve(answer);
    };
    socket.setTimeout(PROBE_MS, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

function listen(server: http.Server, port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      const address = server.address();
      resolve(typeof address === 'object' && address ? address.port : port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen({ port, host, exclusive: true });
  });
}

/** The first byte of every encrypted connection; no http request starts with it. */
const TLS_HANDSHAKE = 22;

/**
 * Lets `server` answer encrypted connections besides plain ones on its one port, so the firewall asks only once. The
 * first byte tells which it is. Returns every open connection, also the ones that have not said anything yet.
 */
function answerEncryptedToo(server: http.Server, options: Pick<ProtocolListenerOptions, 'certificate'>, onFailed: (error: unknown) => void): Set<net.Socket> {
  const open = new Set<net.Socket>();
  const speakHttp = server.listeners('connection');
  server.removeAllListeners('connection');
  const answer = (socket: net.Socket) => { for (const listener of speakHttp) listener.call(server, socket); };
  let encrypting: Promise<tls.Server> | undefined;
  const encryptingServer = (): Promise<tls.Server> => {
    encrypting ??= options.certificate().then(certificate => tls.createServer({ ...certificate, minVersion: 'TLSv1.3', ALPNProtocols: ['http/1.1'] }, answer));
    encrypting.catch(() => { encrypting = undefined; });
    return encrypting;
  };
  server.on('connection', (socket: net.Socket) => {
    open.add(socket);
    const saidNothing = () => { socket.destroy(); };
    socket.on('close', () => open.delete(socket));
    socket.on('error', () => socket.destroy());
    socket.setTimeout(server.headersTimeout, saidNothing);
    socket.once('end', saidNothing);
    socket.once('data', (first: Buffer) => {
      socket.setTimeout(0, saidNothing);
      socket.off('end', saidNothing);
      socket.pause();
      socket.unshift(first);
      if (first[0] !== TLS_HANDSHAKE) {
        answer(socket);
        socket.resume();
        return;
      }
      encryptingServer().then(encrypted => encrypted.emit('connection', socket)).catch(error => {
        onFailed(error);
        socket.destroy();
      });
    });
  });
  return open;
}

interface ForwardContext {
  origin: string;
  pulls: PullSessions;
  pulled: boolean;
  onFailed: (error: Error) => void;
}

/**
 * Hands the call to this FLUJO. A pulled answer is handed out as raw pieces that the caller puts back together, so it
 * is asked for uncompressed: the caller's fetch never sees the compression to undo it.
 */
function forward(request: http.IncomingMessage, response: http.ServerResponse, path: FleetProtocolPath, search: string, context: ForwardContext): void {
  const { origin, pulls, pulled, onFailed } = context;
  const target = urlOn(origin, `${path}${search}`);
  const headers = forwardedRequestHeaders(request.headers, target.host);
  if (pulled) headers['accept-encoding'] = 'identity';
  const upstream = http.request(target, {
    method: request.method,
    headers,
    timeout: UPSTREAM_QUIET_MS,
  });
  let pullId: string | undefined;
  let callerLeft = false;
  const stop = () => {
    callerLeft = true;
    upstream.destroy();
  };
  const failed = (error: Error) => { if (!callerLeft) onFailed(error); };
  response.on('close', () => { if (!pullId && !response.writableFinished) stop(); });
  upstream.on('timeout', () => upstream.destroy(new Error('FLUJO took too long to start answering.')));
  if (pulled) {
    pullId = pulls.open(stop);
    const id = pullId;
    void (async () => {
      const piece = await pulls.take(id, 0, PULL_WAIT_MS);
      if (!piece) { plain(response, 410, 'The answer is gone.'); return; }
      response.writeHead(200, pieceHeaders(id, piece));
      response.end(piece.bytes);
    })();
  }
  upstream.on('response', answer => {
    if (pullId) {
      const id = pullId;
      pulls.head(id, { status: answer.statusCode ?? 502, headers: headRecord(answer.headers) });
      answer.on('data', (chunk: Buffer) => {
        if (!pulls.data(id, chunk, () => answer.resume())) answer.pause();
      });
      answer.on('end', () => pulls.end(id));
      answer.on('error', error => {
        failed(error);
        pulls.end(id, STOPPED_ANSWERING);
      });
      return;
    }
    response.writeHead(answer.statusCode ?? 502, answer.statusMessage, answerHeaders(answer.headers));
    response.flushHeaders();
    answer.pipe(response);
    answer.on('error', error => {
      failed(error);
      response.destroy();
    });
  });
  upstream.on('error', error => {
    failed(error);
    if (pullId) pulls.end(pullId, DID_NOT_ANSWER);
    else plain(response, 502, DID_NOT_ANSWER, neverReachedFlujo(error) ? { [UNDELIVERED_MARK]: '1' } : {});
  });
  request.pipe(upstream);
}

async function answerPoll(response: http.ServerResponse, url: URL, pulls: PullSessions): Promise<void> {
  const id = url.searchParams.get('id') ?? '';
  if (url.searchParams.get('cancel') === '1') {
    pulls.cancel(id);
    plain(response, 200, 'Stopped.');
    return;
  }
  const closed = new AbortController();
  response.on('close', () => closed.abort());
  const piece = await pulls.take(id, Number(url.searchParams.get('offset') ?? 'x'), PULL_WAIT_MS, closed.signal);
  if (!piece) {
    plain(response, 404, 'This answer is not held here (it ended, or nobody asked for it for a minute).');
    return;
  }
  if (closed.signal.aborted) return;
  response.writeHead(200, pieceHeaders(id, piece));
  response.end(piece.bytes);
}

/** Starts the listener on the first free port of `ports` (or any free port). */
export async function startProtocolListener(options: ProtocolListenerOptions): Promise<ProtocolListener> {
  const pulls = new PullSessions();
  const reportError = (error: unknown) => options.onCallFailed?.(isNativeError(error) ? error : new Error(String(error)));
  const server = http.createServer((request, response) => {
    request.socket.setNoDelay(true);
    let url: URL;
    try {
      url = new URL(request.url ?? '/', 'http://listener.invalid');
    } catch {
      plain(response, 400, 'This is not a readable request.');
      return;
    }
    if (url.pathname === PULL_PATH && request.method === 'GET') {
      void answerPoll(response, url, pulls).catch(error => {
        reportError(error);
        plain(response, 500, COULD_NOT_ANSWER);
      });
      return;
    }
    const path = fleetProtocolPath(url.pathname);
    if (!path || !FORWARDED_METHODS.has(request.method ?? '')) {
      plain(response, 404, 'Only FLUJO fleet calls are answered here.');
      return;
    }
    let origin: string;
    try {
      origin = options.origin();
    } catch (error) {
      reportError(error);
      plain(response, 502, DID_NOT_ANSWER);
      return;
    }
    forward(request, response, path, url.search, { origin, pulls, pulled: request.headers[PULL_HEADER] === '1', onFailed: reportError });
  });
  const connections = answerEncryptedToo(server, options, reportError);
  server.requestTimeout = REQUEST_ARRIVES_MS;
  server.headersTimeout = 60_000;
  server.keepAliveTimeout = 30_000;
  const sweep = setInterval(() => pulls.sweep(), 15_000);
  sweep.unref?.();
  let port = 0;
  for (const candidate of options.ports) {
    if (await somethingListens(candidate)) continue;
    try {
      port = await listen(server, candidate, options.host);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE' && (error as NodeJS.ErrnoException).code !== 'EACCES') {
        clearInterval(sweep);
        throw error;
      }
    }
  }
  if (!port) {
    try {
      port = await listen(server, 0, options.host);
    } catch (error) {
      clearInterval(sweep);
      throw error;
    }
  }
  server.on('error', error => options.onError?.(error));
  return {
    port,
    host: options.host,
    pulls,
    get listening() { return server.listening; },
    close: () => new Promise<void>(resolve => {
      clearInterval(sweep);
      pulls.cancelAll();
      server.close(() => resolve());
      for (const socket of connections) socket.destroy();
    }),
  };
}
