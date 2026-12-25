import http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { randomBytes } from 'node:crypto';
import type { FleetOpenRequest, FleetOpenResult, FleetProblem } from '@/shared/types/fleet';
import { createLogger } from '@/utils/logger';
import { fleetFetch, type FleetFetchInit } from './client';
import { sameText, sha256Hex } from './encoding';
import { FleetError, problemFrom } from './errors';
import { recordFleetEvent } from './events';
import { getLink } from './links';
import { normalizeFleetPath } from './scopes';

const log = createLogger('backend/services/fleet/open');

/**
 * Opening another FLUJO (docs/features/fleet.md, "Opening another FLUJO"): a small HTTP server on
 * `127.0.0.1:<free port>` that answers only to the host name `<machineId>.localhost:<port>`, so its cookies never
 * mix with this FLUJO's. Every request travels through the fleet link (scope `impersonate`) to the other FLUJO's
 * root, so pages, `/_next` assets, API calls and live streams work as they are. The first address carries a one-time
 * ticket that becomes an HttpOnly cookie for that host; without it the server answers 401. The server closes after
 * 30 idle minutes. WebSocket upgrades are not carried (FLUJO's own screens use none; `next dev` live reload does).
 */

const TICKET_PARAM = 'fleet-ticket';
const COOKIE = 'flujo_fleet_open';
const TICKET_TTL_MS = 2 * 60_000;
const IDLE_CLOSE_MS = 30 * 60_000;
const IDLE_CHECK_MS = 60_000;
const MAX_BODY_BYTES = 100 * 1024 * 1024;
const FIRST_BYTE_MS = 5 * 60_000;

const DROP_REQUEST_HEADERS = new Set([
  'host', 'connection', 'keep-alive', 'proxy-authorization', 'proxy-connection', 'te', 'trailer', 'transfer-encoding',
  'upgrade', 'content-length', 'cookie', 'forwarded', 'x-real-ip', 'via',
]);
const DROP_RESPONSE_HEADERS = new Set(['connection', 'keep-alive', 'transfer-encoding', 'content-length', 'content-encoding', 'set-cookie']);

interface OpenServer {
  machineId: string;
  server: http.Server;
  port: number;
  host: string;
  tickets: Map<string, number>;
  sessions: Set<string>;
  active: number;
  lastUsedAt: number;
  idleTimer: ReturnType<typeof setInterval>;
  sockets: Set<Socket>;
}

interface OpenGlobals {
  servers: Map<string, Promise<OpenServer>>;
  fetcher?: (machineId: string, path: string, init: FleetFetchInit) => Promise<Response>;
}

const globals = globalThis as typeof globalThis & { __flujoFleetOpen?: OpenGlobals };
const shared = (): OpenGlobals => (globals.__flujoFleetOpen ??= { servers: new Map() });
const carry = (machineId: string, path: string, init: FleetFetchInit) => (shared().fetcher ?? fleetFetch)(machineId, path, init);

/** Lets tests answer the other FLUJO's requests without a link. */
export function setOpenTransportForTests(fetcher: OpenGlobals['fetcher']): void {
  shared().fetcher = fetcher;
}

// ---------- The 401 page, in every language FLUJO speaks (catalog order: en, es, de, fr, it, pt, zh) ----------

const EXPIRED_PAGE: ReadonlyArray<readonly [string, string, string]> = [
  ['en', 'This window needs a fresh link', 'Open the machine again on the page Machines in your FLUJO. Each link works once.'],
  ['es', 'Esta ventana necesita un enlace nuevo', 'Vuelve a abrir la máquina desde Flota en tu FLUJO. Cada enlace funciona una sola vez.'],
  ['de', 'Dieses Fenster braucht einen neuen Link', 'Öffne die Maschine erneut über Flotte in deinem FLUJO. Jeder Link funktioniert nur einmal.'],
  ['fr', 'Cette fenêtre a besoin d’un nouveau lien', 'Rouvrez la machine depuis Flotte dans votre FLUJO. Chaque lien ne fonctionne qu’une fois.'],
  ['it', 'Questa finestra ha bisogno di un nuovo link', 'Riapri la macchina da Flotta nel tuo FLUJO. Ogni link funziona una sola volta.'],
  ['pt', 'Esta janela precisa de um link novo', 'Abra a máquina outra vez a partir de Frota no seu FLUJO. Cada link funciona uma só vez.'],
  ['zh', '此窗口需要新的链接', '请在 FLUJO 的“机群”中重新打开这台机器。每个链接只能使用一次。'],
];

const OPENING_PAGE: ReadonlyArray<readonly [string, string, string]> = [
  ['en', 'Opening the other FLUJO…', 'Continue'],
  ['es', 'Abriendo el otro FLUJO…', 'Continuar'],
  ['de', 'Das andere FLUJO wird geöffnet…', 'Weiter'],
  ['fr', 'Ouverture de l’autre FLUJO…', 'Continuer'],
  ['it', 'Apertura dell’altro FLUJO…', 'Continua'],
  ['pt', 'Abrindo o outro FLUJO…', 'Continuar'],
  ['zh', '正在打开另一个 FLUJO…', '继续'],
];

function pickRow(rows: ReadonlyArray<readonly [string, string, string]>, acceptLanguage: string | undefined): readonly [string, string, string] {
  const wanted = (acceptLanguage ?? '').split(',').map(part => part.split(';')[0].trim().toLowerCase().split('-')[0]).filter(Boolean);
  for (const language of wanted) {
    const row = rows.find(entry => entry[0] === language);
    if (row) return row;
  }
  return rows[0];
}

const pickLanguage = (acceptLanguage: string | undefined) => pickRow(EXPIRED_PAGE, acceptLanguage);

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);

function page(language: string, title: string, text: string, detail?: string): string {
  return `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
    + `<title>${escapeHtml(title)}</title><style>body{font-family:system-ui,sans-serif;max-width:36rem;margin:15vh auto;padding:0 1.5rem;`
    + 'color:#1f2937}h1{font-size:1.4rem}p{line-height:1.5}code{color:#6b7280;font-size:.85rem}</style></head><body>'
    + `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p>${detail ? `<p><code>${escapeHtml(detail)}</code></p>` : ''}</body></html>`;
}

function sendExpired(request: http.IncomingMessage, response: http.ServerResponse): void {
  const [language, title, text] = pickLanguage(request.headers['accept-language']);
  response.writeHead(401, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  response.end(page(language, title, text));
}

/**
 * Answers a ticket with the window's cookie and a page that moves on to `location` by itself. The window was opened
 * from another site, and a browser keeps a SameSite=Strict cookie off every request of that navigation, redirects
 * included; the page's own navigation is same-site, so the cookie goes along.
 */
function sendSession(request: http.IncomingMessage, response: http.ServerResponse, session: string, location: string): void {
  const [language, title, onward] = pickRow(OPENING_PAGE, request.headers['accept-language']);
  const target = escapeHtml(location);
  response.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'set-cookie': `${COOKIE}=${session}; HttpOnly; SameSite=Strict; Path=/`,
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
  });
  response.end(`<!doctype html><html lang="${language}"><head><meta charset="utf-8"><meta http-equiv="refresh" content="0; url=${target}">`
    + `<title>${escapeHtml(title)}</title></head><body style="font-family:system-ui,sans-serif;max-width:36rem;margin:15vh auto;padding:0 1.5rem">`
    + `<p>${escapeHtml(title)}</p><p><a href="${target}">${escapeHtml(onward)}</a></p></body></html>`);
}

function sendProblem(request: http.IncomingMessage, response: http.ServerResponse, problem: FleetProblem, status: number): void {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  const wantsPage = (request.headers.accept ?? '').includes('text/html');
  if (wantsPage) {
    response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    response.end(page('en', problem.message, problem.action ?? '', problem.detail));
    return;
  }
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-flujo-fleet-problem': problem.code });
  response.end(JSON.stringify({ error: problem.message, problem }));
}

// ---------- Cookies and headers ----------

function cookiesOf(header: string | undefined): Array<[string, string]> {
  if (!header) return [];
  return header.split(';').map(part => part.trim()).filter(Boolean).map(part => {
    const index = part.indexOf('=');
    return index === -1 ? [part, ''] as [string, string] : [part.slice(0, index).trim(), part.slice(index + 1).trim()] as [string, string];
  });
}

/** Drops `Domain` so the other FLUJO's cookies stay on this view's own host. */
export function stripCookieDomain(setCookie: string): string {
  return setCookie.split(';').filter(part => !/^\s*domain\s*=/i.test(part)).join(';');
}

function forwardHeaders(request: http.IncomingMessage): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    const lower = name.toLowerCase();
    if (value === undefined || DROP_REQUEST_HEADERS.has(lower) || lower.startsWith('x-flujo-fleet-') || lower.startsWith('x-forwarded-')
      || lower === 'x-flujo-owner-gate') continue;
    headers[lower] = Array.isArray(value) ? value.join(', ') : value;
  }
  const peerCookies = cookiesOf(request.headers.cookie).filter(([name]) => name !== COOKIE);
  if (peerCookies.length > 0) headers.cookie = peerCookies.map(([name, value]) => `${name}=${value}`).join('; ');
  return headers;
}

function hasSession(state: OpenServer, request: http.IncomingMessage): boolean {
  const value = cookiesOf(request.headers.cookie).find(([name]) => name === COOKIE)?.[1];
  if (!value) return false;
  for (const session of state.sessions) if (sameText(session, value)) return true;
  return false;
}

async function readBody(request: http.IncomingMessage): Promise<Buffer | undefined> {
  if (request.method === 'GET' || request.method === 'HEAD') return undefined;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw FleetError.of('INVALID_REQUEST', 'This upload is larger than 100 MB and cannot be sent to the other machine.');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

// ---------- The server ----------

async function handle(state: OpenServer, request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
  if ((request.headers.host ?? '').toLowerCase() !== state.host) {
    response.writeHead(421, { 'content-type': 'text/plain; charset=utf-8' });
    response.end(`This address only answers as http://${state.host}/`);
    return;
  }
  const url = new URL(request.url ?? '/', 'http://view.invalid');
  const ticket = url.searchParams.get(TICKET_PARAM);
  if (ticket === null && !hasSession(state, request)) {
    sendExpired(request, response);
    return;
  }
  if (ticket !== null) url.searchParams.delete(TICKET_PARAM);
  let path: string;
  try {
    path = normalizeFleetPath(`${url.pathname}${url.search}`);
  } catch (error) {
    sendProblem(request, response, problemFrom(error), 400);
    return;
  }
  if (ticket !== null) {
    const hash = sha256Hex(ticket);
    const expiresAt = state.tickets.get(hash);
    state.tickets.delete(hash);
    if (!expiresAt || expiresAt < Date.now()) {
      sendExpired(request, response);
      return;
    }
    const session = randomBytes(32).toString('base64url');
    state.sessions.add(session);
    sendSession(request, response, session, path);
    return;
  }
  const abort = new AbortController();
  response.on('close', () => abort.abort());
  let answer: Response;
  try {
    const body = await readBody(request);
    answer = await carry(state.machineId, path, {
      method: request.method ?? 'GET',
      headers: forwardHeaders(request),
      ...(body ? { body } : {}),
      signal: abort.signal,
      timeoutMs: FIRST_BYTE_MS,
    });
  } catch (error) {
    if (abort.signal.aborted) return;
    const problem = problemFrom(error);
    sendProblem(request, response, problem, error instanceof FleetError ? error.status : 502);
    return;
  }
  const headers: http.OutgoingHttpHeaders = {};
  answer.headers.forEach((value, name) => {
    if (!DROP_RESPONSE_HEADERS.has(name.toLowerCase())) headers[name] = value;
  });
  const cookies = answer.headers.getSetCookie().map(stripCookieDomain);
  if (cookies.length > 0) headers['set-cookie'] = cookies;
  response.writeHead(answer.status, headers);
  if (!answer.body || request.method === 'HEAD') {
    response.end();
    await answer.body?.cancel().catch(() => undefined);
    return;
  }
  const stream = Readable.fromWeb(answer.body as NodeReadableStream<Uint8Array>);
  stream.on('error', error => {
    log.warn(`The answer from ${state.machineId} broke off`, error);
    response.destroy(error);
  });
  response.on('close', () => stream.destroy());
  stream.pipe(response);
}

function closeServer(state: OpenServer, why: string): void {
  clearInterval(state.idleTimer);
  const servers = shared().servers;
  servers.delete(state.machineId);
  state.server.close();
  for (const socket of state.sockets) socket.destroy();
  log.info(`Fleet: closed the view of ${state.machineId} (${why})`);
}

async function startServer(machineId: string): Promise<OpenServer> {
  const server = http.createServer();
  const sockets = new Set<Socket>();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const port = (server.address() as AddressInfo).port;
  const state: OpenServer = {
    machineId, server, port, host: `${machineId}.localhost:${port}`, tickets: new Map(), sessions: new Set(), active: 0,
    lastUsedAt: Date.now(), sockets,
    idleTimer: setInterval(() => {
      if (state.active === 0 && Date.now() - state.lastUsedAt > IDLE_CLOSE_MS) closeServer(state, 'unused for 30 minutes');
    }, IDLE_CHECK_MS),
  };
  state.idleTimer.unref?.();
  server.on('request', (request: http.IncomingMessage, response: http.ServerResponse) => {
    state.active += 1;
    state.lastUsedAt = Date.now();
    response.on('close', () => {
      state.active -= 1;
      state.lastUsedAt = Date.now();
    });
    handle(state, request, response).catch(error => {
      log.warn(`The view of ${machineId} failed a request`, error);
      sendProblem(request, response, problemFrom(error), 500);
    });
  });
  server.on('upgrade', (_request: http.IncomingMessage, socket: Socket) => {
    socket.end('HTTP/1.1 501 Not Implemented\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\n'
      + 'Live connections (WebSocket) are not carried over to another machine.\r\n');
  });
  server.unref();
  return state;
}

function serverFor(machineId: string): Promise<OpenServer> {
  const servers = shared().servers;
  const running = servers.get(machineId);
  if (running) return running;
  const starting = startServer(machineId);
  servers.set(machineId, starting);
  starting.catch(() => { if (servers.get(machineId) === starting) servers.delete(machineId); });
  return starting;
}

/** Starts (or reuses) the view of `machineId` and returns its address with a fresh one-time ticket. */
/** The page to open first: a plain path on the other FLUJO (`/` when none is asked for). */
function startPath(path: string | undefined): URL {
  if (path === undefined || path === '') return new URL('/', 'http://view.invalid');
  if (typeof path !== 'string' || path.length > 2_000) {
    throw FleetError.of('INVALID_REQUEST', 'The page to open is a path such as /chat?id=… on that machine.', { detail: String(path).slice(0, 200) });
  }
  const url = new URL(normalizeFleetPath(path), 'http://view.invalid');
  url.searchParams.delete(TICKET_PARAM);
  return url;
}

/**
 * Opens the other FLUJO in its own view. `path` (`FleetOpenRequest`) names the first page, for example a chat; the
 * one-time ticket rides on that address and the view drops it before the page loads.
 */
export async function openMachine(machineId: string, request: FleetOpenRequest = {}): Promise<FleetOpenResult> {
  const start = startPath(request.path);
  const link = await getLink(machineId);
  if (!link) throw FleetError.of('NOT_LINKED', 'This machine is not connected.', { detail: machineId, action: 'Connect it on the page Machines first.' });
  if (!link.scopesHeld.includes('impersonate')) {
    throw FleetError.of('SCOPE_DENIED', 'That machine does not let this one open it.', {
      action: 'On that machine, open Machines and allow "Open it in a browser" for this machine.',
    });
  }
  const state = await serverFor(machineId);
  const ticket = randomBytes(32).toString('base64url');
  const now = Date.now();
  for (const [hash, expiresAt] of state.tickets) if (expiresAt < now) state.tickets.delete(hash);
  state.tickets.set(sha256Hex(ticket), now + TICKET_TTL_MS);
  state.lastUsedAt = now;
  recordFleetEvent({ kind: 'rpc', toMachineId: machineId, machineId, text: `Opened ${link.localName ?? link.card.name}` });
  start.searchParams.set(TICKET_PARAM, ticket);
  return { url: `http://${state.host}${start.pathname}${start.search}`, expiresAt: new Date(now + TICKET_TTL_MS).toISOString() };
}

/** Closes every open view (tests, shutdown). */
export async function closeOpenViews(): Promise<void> {
  const servers = [...shared().servers.values()];
  await Promise.all(servers.map(async starting => {
    const state = await starting.catch(() => null);
    if (state) closeServer(state, 'closed');
  }));
}

/** The port of a running view, for tests. */
export async function openViewPort(machineId: string): Promise<number | null> {
  const running = shared().servers.get(machineId);
  return running ? (await running).port : null;
}
