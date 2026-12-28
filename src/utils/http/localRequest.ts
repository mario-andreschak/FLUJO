import { NextResponse } from 'next/server';
import { currentActor } from '../../backend/services/accounts/context';
import { containerCallers, isCallerNoted, isPassedOnFromThisComputer } from './callers';
import { NAMELESS_WEBSITE } from '../../shared/types/websites';
import { actsWhenOpened } from './publicApiAllowlist';
import { getExposureMode, type ExposureMode } from './exposureMode';

/**
 * Localhost / DNS-rebinding origin guard for local-only `/api/*` routes (#131).
 *
 * FLUJO is a single-user, localhost-posture app. Several internal routes execute
 * shell commands, read/delete arbitrary files, or hand back secrets (`/api/git`,
 * `/api/backup`, `/api/restore`, `/api/browse`, `/api/cwd`). Combined with a
 * permissive `Access-Control-Allow-Origin`, a cross-origin *simple* POST (e.g.
 * `Content-Type: text/plain`, no CORS preflight) from any page in the user's
 * browser can reach these routes — a drive-by RCE vector.
 *
 * This guard is the same defense already used by the MCP transports and the
 * inbound webhook route (originally `isLocalRequest` in
 * `backend/services/mcp/proxyForward.ts`, moved here so command-executing routes
 * don't have to import from `backend/services/mcp`). Semantics preserved exactly:
 *   - the Host must be localhost-family (localhost / 127.0.0.1 / ::1),
 *   - a present, non-localhost Origin is rejected (the rebinding vector),
 *   - a missing Origin (native, non-browser client) is allowed.
 *
 * It reads only the Host/Origin headers, so — unlike the encryption lock gate
 * (`assertUnlocked`, which needs in-process state) — it could also run in
 * middleware; it is kept as an in-handler call for parity and testability.
 *
 * PRIMARY CONTROL (#142): `src/middleware.ts` now runs `isLocalRequest` against
 * EVERY `/api/:path*` request and returns 403 by default (fail-closed), except
 * for the explicit public allow-list in `publicApiAllowlist.ts`. So new `/api`
 * routes are guarded automatically. The highest-risk handlers (command / secret
 * sinks) additionally keep `assertLocalRequest(request)` at the top of the
 * handler as DEFENSE-IN-DEPTH — do not remove those. `assertUnlocked()` alone is
 * a no-op while the app is unlocked and does NOT stop cross-origin drive-by
 * requests.
 *
 * NETWORK EXPOSURE: Settings has one three-state control. `localhost` keeps the
 * original loopback-only posture; `network` additionally accepts private/link-
 * local addresses and this machine's startup-discovered hostnames; `public`
 * accepts any syntactically valid Host but still requires browser Origins to
 * match that Host. The matching-Origin rule keeps public mode from turning the
 * guard into a cross-site request forgery bypass.
 *
 * `FLUJO_EXTRA_LOCAL_HOSTS` remains a read-only compatibility input for old
 * hosted deployments. It is no longer part of the documented configuration.
 */

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

function normalizeHostname(hostname: string): string {
  return hostname.toLowerCase().replace(/^\[|\]$/g, '');
}

/** Parse `FLUJO_EXTRA_LOCAL_HOSTS` (see module doc). Read per call — it is a
 *  cheap split, and lazy reads keep the guard testable and Edge-safe. */
function extraLocalHosts(): string[] {
  const raw = process.env.FLUJO_EXTRA_LOCAL_HOSTS;
  if (!raw) return [];
  return raw
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.length > 0 && e !== '.');
}

function runtimeLocalHosts(): string[] {
  const raw = process.env.FLUJO_RUNTIME_LOCAL_HOSTS;
  if (!raw) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

function isPrivateIpv4(hostname: string): boolean {
  const parts = hostname.split('.');
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part))) return false;
  const octets = parts.map(Number);
  if (octets.some((part) => part < 0 || part > 255)) return false;
  const [a, b] = octets;
  return a === 10
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 169 && b === 254);
}

function isPrivateIpv6(hostname: string): boolean {
  // A DNS name such as fc.example must never inherit an IP address's trust.
  // URL validates and canonicalizes bracketed IPv6 without a Node-only import,
  // keeping this helper usable by both the request proxy and route handlers.
  if (!hostname.includes(':')) return false;
  try {
    const literal = new URL(`http://[${hostname}]/`).hostname.slice(1, -1);
    const firstHextet = Number.parseInt(literal.split(':')[0], 16);
    return (firstHextet & 0xfe00) === 0xfc00 // unique-local fc00::/7
      || (firstHextet & 0xffc0) === 0xfe80; // link-local fe80::/10
  } catch {
    return false;
  }
}

function matchesLegacyHost(hostname: string): boolean {
  return extraLocalHosts().some((entry) =>
    entry.startsWith('.') ? hostname.endsWith(entry) : hostname === entry,
  );
}

function usesLegacyHostPolicy(): boolean {
  return process.env.FLUJO_EXPOSURE_MODE_SOURCE === 'legacy'
    || (!process.env.FLUJO_EXPOSURE_MODE && extraLocalHosts().length > 0);
}

function isNetworkHostname(hostname: string): boolean {
  return isPrivateIpv4(hostname)
    || isPrivateIpv6(hostname)
    || runtimeLocalHosts().includes(hostname)
    || ['.local', '.lan', '.home', '.internal', '.localdomain'].some((suffix) =>
      hostname.endsWith(suffix),
    );
}

/** Whether a bare hostname is allowed by the active exposure mode. */
function isTrustedHostname(hostname: string, mode: ExposureMode): boolean {
  const h = normalizeHostname(hostname);
  if (LOCAL_HOSTS.has(h)) return true;
  if (mode === 'public') return /^[a-z0-9._-]+$/i.test(h) || h.includes(':');
  if (mode === 'network') {
    return usesLegacyHostPolicy() ? matchesLegacyHost(h) : isNetworkHostname(h);
  }
  // Preserve old hosted installs until they save the new setting.
  return usesLegacyHostPolicy() && matchesLegacyHost(h);
}

/** Extract the bare hostname from a Host header value (strips port; handles IPv6 brackets). */
function hostnameOf(hostHeader: string | null): string | null {
  if (!hostHeader) return null;
  const h = hostHeader.trim();
  if (h === '::1') return h;
  if (h.startsWith('[')) {
    const match = /^\[([^\]]+)\](?::(\d{1,5}))?$/.exec(h);
    if (!match) return null;
    if (match[2] && Number(match[2]) > 65_535) return null;
    return match[1];
  }
  const match = /^([^:@\s]+)(?::(\d{1,5}))?$/.exec(h);
  if (!match) return null;
  if (match[2] && Number(match[2]) > 65_535) return null;
  return match[1] || null;
}

/**
 * Whether a request is local. Blocks the DNS-rebinding vector: a browser tricked
 * into hitting `localhost` carries the attacker's domain in Host and an attacker
 * Origin, while native clients connect to a localhost Host and send no Origin. We
 * allow only localhost-family Hosts, and reject any non-localhost Origin when
 * present.
 */
export function isLocalRequest(host: string | null, origin: string | null): boolean {
  const mode = getExposureMode();
  const h = hostnameOf(host);
  if (!h || !isTrustedHostname(h, mode)) return false;
  if (origin) {
    try {
      const originHostname = normalizeHostname(new URL(origin).hostname);
      if (!isTrustedHostname(originHostname, mode)) return false;
      // Public mode trusts arbitrary hostnames for native clients, so browser
      // requests must remain same-host (ports may differ for local tooling).
      if (
        (mode === 'public' || (mode === 'network' && !usesLegacyHostPolicy()))
        && originHostname !== normalizeHostname(h)
        && !(LOCAL_HOSTS.has(originHostname) && LOCAL_HOSTS.has(normalizeHostname(h)))
      ) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

/** A browser that opens an address which does something. PowerShell is none, although it calls itself one. */
function opensWhatActs({ method, url, headers }: Request): boolean {
  const agent = headers.get('user-agent') ?? '';
  return (method === 'GET' || method === 'HEAD') && agent.startsWith('Mozilla/') && !agent.includes('PowerShell/') && actsWhenOpened(url);
}

/**
 * The other website a request comes from, or undefined for FLUJO's own page, a page of this computer and a program.
 * Browsers name the page in Origin. They leave it out when a page only opens an address or shows a picture, and then
 * say in Sec-Fetch-Site that another website is behind it. An older browser, and any over plain http, does not say that,
 * and `none` stands for a link in a mail too: what acts when it is opened is then for FLUJO's own page only.
 */
export function otherWebsiteOf(request: Request): string | undefined {
  const { headers } = request;
  const site = headers.get('sec-fetch-site');
  const namesNoOther = site === 'same-origin' || ((!site || site === 'none') && !opensWhatActs(request));
  const website = headers.get('origin') ?? (namesNoOther ? undefined : addressOfPage(headers.get('referer')));
  return !website || isLocalRequest(headers.get('host'), website) ? undefined : website;
}

/**
 * Whether a browser only follows a link or shows a picture whose address acts. Anybody can write such an address into a
 * mail, and an AI into a chat on FLUJO's own page. A script of a page and a program ask for an answer they can read.
 */
export function isOnlyOpened(request: Request): boolean {
  const { headers } = request;
  const what = headers.get('sec-fetch-dest');
  const looks = what ? what !== 'empty' : headers.get('sec-fetch-site') === 'none' || /^(?:image\/|text\/html)/.test(headers.get('accept') ?? '');
  return looks && opensWhatActs(request);
}

function addressOfPage(referer: string | null): string {
  return referer && URL.canParse(referer) ? new URL(referer).origin : NAMELESS_WEBSITE;
}

/**
 * Strict loopback-only variant for trusted control-plane capabilities that are
 * intentionally unavailable in network/public exposure modes. A missing
 * Origin remains valid for native localhost clients; when present, Origin must
 * also be loopback-family to retain the DNS-rebinding defense.
 */
export function isLoopbackRequest(host: string | null, origin: string | null): boolean {
  const hostName = hostnameOf(host);
  if (!hostName || !LOCAL_HOSTS.has(normalizeHostname(hostName))) return false;
  if (!origin) return true;
  try {
    return LOCAL_HOSTS.has(normalizeHostname(new URL(origin).hostname));
  } catch {
    return false;
  }
}

/** Loopback peer addresses that Next's self-injected `x-forwarded-for` carries
 *  for a genuine local client (Windows reports IPv6-mapped forms). */
function isLoopbackAddress(value: string): boolean {
  const address = value.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (!address) return false;
  if (address === '::1' || address === '::ffff:127.0.0.1' || address === 'localhost') return true;
  return address.startsWith('127.');
}

/**
 * Whether the request carries evidence of a REAL reverse proxy in front of FLUJO.
 *
 * The mere PRESENCE of an `x-forwarded-*` header proves nothing: Next's own
 * server unconditionally synthesizes `x-forwarded-host`, `x-forwarded-port`,
 * `x-forwarded-proto` and `x-forwarded-for` for EVERY request before a handler
 * ever sees it (`next/dist/server/base-server.js`, "Update the `x-forwarded-*`
 * headers"). Treating presence as proof therefore denied EVERY strict-loopback
 * request under a real server — silently disabling the whole Persona control
 * plane — while unit tests that hand-build `NextRequest`s still passed.
 *
 * So compare the values against what a direct local connection must look like:
 *   - `forwarded` / `x-real-ip` are never synthesized by Next => presence is proof;
 *   - `x-forwarded-host` mirrors Host => a DIFFERENT value means a proxy rewrote it;
 *   - `x-forwarded-for` mirrors the socket peer => any non-loopback hop, or a
 *     multi-hop chain, means the peer is not a local client, unless Docker
 *     passes on a port that only this computer reaches (callers.ts);
 *   - `x-forwarded-proto` is `http` for FLUJO's local listener => `https`
 *     indicates a TLS-terminating proxy.
 */
export function hasUntrustedForwarding(request: Request): boolean {
  if (request.headers.get('forwarded') !== null) return true;
  if (request.headers.get('x-real-ip') !== null) return true;

  const host = request.headers.get('host');
  const forwardedHost = request.headers.get('x-forwarded-host');
  if (
    forwardedHost !== null
    && (!host || forwardedHost.trim().toLowerCase() !== host.trim().toLowerCase())
  ) {
    return true;
  }

  const forwardedFor = request.headers.get('x-forwarded-for');
  if (forwardedFor !== null) {
    const hops = forwardedFor.split(',').map(hop => hop.trim()).filter(Boolean);
    if (hops.length > 1 || !isCallerNoted(request)) return true;
    if (hops.some(hop => !isLoopbackAddress(hop) && !isPassedOnFromThisComputer(request, hop))) return true;
  }

  const forwardedProto = request.headers.get('x-forwarded-proto');
  if (forwardedProto !== null && forwardedProto.trim().toLowerCase() !== 'http') return true;

  return false;
}

export const OWNER_GATE_HEADER = 'x-flujo-owner-gate';

/**
 * Whether a request came through the owner's sign-in proxy: a FLUJO kept in localhost mode on a server, reachable
 * only through a password gate in front of it (for example Caddy with basic auth, which rewrites Host and Origin to
 * localhost). That proxy adds `X-Flujo-Owner-Gate: <FLUJO_OWNER_GATE_TOKEN>` after the sign-in and overwrites any
 * such header a client sent. Only routes that opt in (`ownerGate: true`, read-only owner views such as the Waves
 * views) accept it; everything else stays strict loopback. Needs a token of at least 32 characters.
 */
export function hasOwnerGateProof(request: Request): boolean {
  const expected = process.env.FLUJO_OWNER_GATE_TOKEN ?? '';
  const given = request.headers.get(OWNER_GATE_HEADER) ?? '';
  if (expected.length < 32 || given.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < expected.length; index++) difference |= expected.charCodeAt(index) ^ given.charCodeAt(index);
  return difference === 0;
}

/** Host-only half of the exposure policy for intentionally public routes. */
export function isRequestHostAllowed(host: string | null): boolean {
  const hostname = hostnameOf(host);
  return Boolean(hostname && isTrustedHostname(hostname, getExposureMode()));
}

/** 403 for a cross-origin / DNS-rebinding attempt on a local-only route. */
export function nonLocalResponse(): NextResponse {
  return NextResponse.json(
    { error: 'Forbidden: this endpoint only accepts local requests.' },
    { status: 403 },
  );
}

/** FLUJO in Docker is asked at localhost, but nothing tells it that only this computer reaches its port. */
export function mayBeAtUnknownComputer(request: Request): boolean {
  return containerCallers() !== undefined && getExposureMode() === 'localhost'
    && isLoopbackRequest(request.headers.get('host'), request.headers.get('origin'));
}

/**
 * Returns a 403 NextResponse when the request's Host/Origin fail the localhost /
 * DNS-rebinding check, or `null` when the request may proceed. Mirrors the
 * `assertUnlocked()` ergonomics (but is synchronous):
 *
 *   const notLocal = assertLocalRequest(request);
 *   if (notLocal) return notLocal;
 *
 * `strictLoopback` asks for the person this FLUJO belongs to. Without sign-in that is whoever sits at this computer.
 * When people sign in, it is the person (or the automation) this request works for, wherever they are:
 * `gateAccountRequest` has already checked what they may do in this workspace, and that is the same at the computer
 * and away from it.
 * `thisComputerOnly` is for what a sign-in is not enough for: the screen, the key that opens every workspace, and
 * proof that both programs run on the same computer.
 */
export function assertLocalRequest(
  request: Request,
  options: { strictLoopback?: boolean; ownerGate?: boolean; thisComputerOnly?: boolean } = {},
): NextResponse | null {
  if (options.strictLoopback && !options.thisComputerOnly && currentActor()) return assertLocalRequest(request);
  const hasForwardingHeaders = hasUntrustedForwarding(request);
  // A read-only owner view may also be reached through the owner's own sign-in proxy (see hasOwnerGateProof).
  if (options.strictLoopback && options.ownerGate && getExposureMode() === 'localhost'
    && isLoopbackRequest(request.headers.get('host'), request.headers.get('origin')) && hasOwnerGateProof(request)) {
    return null;
  }
  const allowed = options.strictLoopback
    // Host and Origin are client-controlled headers. They become a meaningful
    // local trust boundary only while FLUJO's launcher has selected localhost
    // exposure and bound Next to 127.0.0.1. In network/public mode a remote
    // native client could otherwise spoof `Host: localhost`.
    ? !hasForwardingHeaders
      && getExposureMode() === 'localhost'
      && isLoopbackRequest(request.headers.get('host'), request.headers.get('origin'))
    : isLocalRequest(request.headers.get('host'), request.headers.get('origin'));
  if (allowed) return null;
  if (options.strictLoopback && mayBeAtUnknownComputer(request)) {
    return NextResponse.json({ error: 'FLUJO runs in Docker and cannot see that you are at this computer.', code: 'COMPUTER_UNKNOWN' }, { status: 403 });
  }
  return options.thisComputerOnly
    ? NextResponse.json({ error: 'This works only on the computer FLUJO runs on.', code: 'THIS_COMPUTER_ONLY' }, { status: 403 })
    : nonLocalResponse();
}

/**
 * Owner-only check for a route that CHANGES something and also accepts the owner's sign-in gate (#1817, the first
 * such route: the swarm fleets' controls). Returns a 403 response, or null when the request may proceed.
 *
 * - On the machine itself: the strict loopback rule of `assertLocalRequest(request, { strictLoopback: true })`.
 * - Through the owner's sign-in proxy: `hasOwnerGateProof`, only while FLUJO is in localhost mode.
 *
 * Either way it must be a same-origin request of FLUJO's own page. The sign-in proxy rewrites Host and Origin to
 * localhost, and a browser sends the proxy's sign-in along with a request another site starts, so Host/Origin prove
 * nothing there. What does: `Sec-Fetch-Site`, which the browser sets itself and no page can change, must be
 * `same-origin` (a same-site page or another site is refused); and the body must be `application/json` plus the
 * `X-Flujo-Owner-Action: 1` header, which another site cannot send without a CORS preflight FLUJO never grants.
 * A native client on the machine (no Sec-Fetch-Site) is still allowed by the loopback rule alone, as everywhere else.
 * When people sign in, the signed-in person takes the place of the machine, as in `assertLocalRequest`.
 */
export const OWNER_ACTION_HEADER = 'x-flujo-owner-action';

export function assertOwnerWriteRequest(request: Request): NextResponse | null {
  const fetchSite = request.headers.get('sec-fetch-site');
  const contentType = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  const marked = request.headers.get(OWNER_ACTION_HEADER) === '1';
  if (contentType !== 'application/json' || !marked) return nonLocalResponse();
  if (fetchSite !== null && fetchSite !== 'same-origin') return nonLocalResponse();
  const viaGate = request.headers.get(OWNER_GATE_HEADER) !== null;
  if (viaGate) {
    // Behind the gate only a browser that says where the request comes from is trusted.
    if (fetchSite !== 'same-origin' || !hasOwnerGateProof(request) || getExposureMode() !== 'localhost'
      || !isLoopbackRequest(request.headers.get('host'), request.headers.get('origin'))) return nonLocalResponse();
    return null;
  }
  return assertLocalRequest(request, { strictLoopback: true });
}
