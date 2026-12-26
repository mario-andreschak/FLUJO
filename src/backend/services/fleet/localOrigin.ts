import { networkInterfaces } from 'node:os';
import { isLoopbackHost } from './addressKinds';
import { FleetError } from './errors';

/**
 * This FLUJO's own loopback origin, for calls to itself (fleet calls from linked machines run here this way).
 *
 * Where the port comes from, in order:
 * 1. `__NEXT_PRIVATE_ORIGIN` and `PORT`, which Next.js sets itself once its server listens (`next dev`/`next start`,
 *    every launcher: launch-next.mjs, the desktop app, the Docker CMD `-p 4200`), so they hold the real port even
 *    when Next moved to another one;
 * 2. `FLUJO_PORT`, then the port of `FLUJO_BASE_URL`, which the launchers set before Next starts.
 * No guess: without any of them this throws, and `verifiedLocalOrigin` additionally proves the origin answers with
 * this machine's own fleet card before a peer's call is sent there.
 */

const LOOPBACK_V4 = '127.0.0.1';

function validPort(value: string | undefined): string | null {
  if (!value || !/^\d{1,5}$/.test(value.trim())) return null;
  const port = Number(value.trim());
  return port >= 1 && port <= 65_535 ? String(port) : null;
}

function originFromNext(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const port = validPort(url.port) ?? (url.protocol === 'https:' ? '443' : '80');
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    // Next prints `localhost` for a server on every address (0.0.0.0, ::) and `[::1]` for one on `::`; 127.0.0.1
    // reaches all of those. A server bound to ::1 alone keeps its own address.
    const loopback = host === '::1' ? '[::1]' : LOOPBACK_V4;
    return `${url.protocol}//${loopback}:${port}`;
  } catch {
    return null;
  }
}

export function localOrigin(env: NodeJS.ProcessEnv = process.env): string {
  const fromNext = originFromNext(env.__NEXT_PRIVATE_ORIGIN);
  if (fromNext) return fromNext;
  const port = validPort(env.PORT) ?? validPort(env.FLUJO_PORT) ?? (() => {
    try {
      return env.FLUJO_BASE_URL ? validPort(new URL(env.FLUJO_BASE_URL).port) : null;
    } catch {
      return null;
    }
  })();
  if (port) return `http://${LOOPBACK_V4}:${port}`;
  throw FleetError.of('INTERNAL', 'FLUJO does not know its own address yet.', {
    detail: 'Neither the web server (PORT) nor the launcher (FLUJO_PORT, FLUJO_BASE_URL) told FLUJO which port it uses.',
    action: 'Start FLUJO with its launcher, or set FLUJO_PORT to the port FLUJO listens on.',
  });
}

const isOfThisComputer = (host: string): boolean =>
  Object.values(networkInterfaces()).some((addresses) => addresses?.some(({ address }) => address === host.replace(/^\[|\]$/g, '')));

/** Whether this address leads to this FLUJO itself. */
export function isOwnAddress(address: string | undefined): boolean {
  if (!address || !URL.canParse(address)) return false;
  const { hostname, port, protocol } = new URL(address);
  try {
    return (isLoopbackHost(hostname) || isOfThisComputer(hostname)) && port === new URL(localOrigin()).port && protocol === 'http:';
  } catch {
    return false;
  }
}

interface OriginGlobals { verified?: { origin: string; machineId: string; at: number } }
const globals = globalThis as typeof globalThis & { __flujoFleetLocalOrigin?: OriginGlobals };
const shared = (): OriginGlobals => (globals.__flujoFleetLocalOrigin ??= {});
const RECHECK_MS = 10 * 60_000;
const PROBE_TIMEOUT_MS = 10_000;

/**
 * `localOrigin()`, after checking once (and again every 10 minutes) that it answers with this machine's own card, so
 * a peer's call can never land on another program or another FLUJO that happens to hold the port.
 */
export async function verifiedLocalOrigin(machineId: string, fetcher: typeof fetch = fetch): Promise<string> {
  const origin = localOrigin();
  const state = shared();
  const now = Date.now();
  if (state.verified && state.verified.origin === origin && state.verified.machineId === machineId && now - state.verified.at < RECHECK_MS) {
    return origin;
  }
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetcher(`${origin}/api/fleet/protocol/card`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS), cache: 'no-store' });
      const body = await response.json().catch(() => null) as { card?: { machineId?: unknown } } | null;
      if (response.ok && body?.card?.machineId === machineId) {
        state.verified = { origin, machineId, at: now };
        return origin;
      }
      throw FleetError.of('INTERNAL', 'FLUJO\'s own address answers as another program.', {
        detail: `${origin} answered ${response.status} with ${body?.card?.machineId ? `machine ${String(body.card.machineId)}` : 'no fleet card'}; this machine is ${machineId}.`,
        action: 'Restart FLUJO with its launcher so it knows its own port, or set FLUJO_PORT to the port it listens on.',
      });
    } catch (error) {
      lastError = error;
      if (error instanceof FleetError) throw error;
      await new Promise(resolve => { setTimeout(resolve, 250 * (attempt + 1)).unref?.(); });
    }
  }
  throw FleetError.of('INTERNAL', 'FLUJO cannot reach its own address.', {
    detail: `${origin}: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
    action: 'Restart FLUJO with its launcher so it knows its own port, or set FLUJO_PORT to the port it listens on.',
  });
}

export function forgetVerifiedLocalOrigin(): void {
  shared().verified = undefined;
}
