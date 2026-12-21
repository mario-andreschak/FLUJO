import path from 'node:path';
import type { FleetProblem } from '@/shared/types/fleet';
import { fleetProblem } from './errors';
import { findProgram } from './programCheck';
import { runProgram, type ProgramRunner } from './programRun';

/**
 * "Reach this FLUJO over Tailscale" (docs/features/fleet.md, "Routes between machines"). FLUJO asks the tailscale
 * command line whether it is signed in (`tailscale status --json`), then runs `tailscale serve --bg --https=<port>
 * http://127.0.0.1:<listener port>`, so the machine's tailnet HTTPS name reaches the protocol-only listener and never
 * FLUJO's own port. Turning it off removes only the serve entry FLUJO added (`tailscale serve --https=<port> off`).
 */

const STATUS_TIMEOUT_MS = 15_000;
const SERVE_TIMEOUT_MS = 45_000;
/** Ports `tailscale serve` can use for HTTPS that FLUJO tries, in order, skipping one the person already serves. */
const HTTPS_PORTS = [443, 8443, 10000];
const WELL_KNOWN = process.platform === 'win32'
  ? [path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Tailscale', 'tailscale.exe')]
  : process.platform === 'darwin'
    ? ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale']
    : ['/usr/bin/tailscale', '/usr/local/bin/tailscale'];

export interface TailscaleSelf {
  /** `machine.tailnet.ts.net`, without the final dot. */
  dnsName: string;
  /** Whether the tailnet hands out HTTPS certificates (needed for `tailscale serve` over HTTPS). */
  httpsReady: boolean;
}

export type TailscaleStatus =
  | { state: 'not-installed'; problem: FleetProblem }
  | { state: 'signed-out'; problem: FleetProblem; program: string }
  | { state: 'ready'; program: string; self: TailscaleSelf };

export interface TailscaleServeEntry {
  httpsPort: number;
  /** The proxy target, e.g. `http://127.0.0.1:4210`. */
  target?: string;
}

export interface TailscaleDeps {
  run: ProgramRunner;
  find: () => Promise<string | null>;
}

export async function findTailscale(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const configured = env.FLUJO_TAILSCALE?.trim();
  if (configured) return findProgram(configured, env);
  const onPath = await findProgram('tailscale', env);
  if (onPath) return onPath;
  for (const candidate of WELL_KNOWN) {
    const found = await findProgram(candidate, env);
    if (found) return found;
  }
  return null;
}

export const defaultTailscaleDeps: TailscaleDeps = { run: runProgram, find: () => findTailscale() };

function words(result: { stdout: string; stderr: string }): string {
  return `${result.stderr}\n${result.stdout}`.replace(/\s+/g, ' ').trim().slice(0, 600);
}

const NOT_INSTALLED = (): FleetProblem => fleetProblem('PROGRAM_MISSING', 'Tailscale is not installed on this computer.', {
  action: 'Install Tailscale, sign in, then turn this on again. Tailscale is free for personal use.',
  href: 'https://tailscale.com/download',
});

interface StatusJson { BackendState?: string; Self?: { DNSName?: string }; CertDomains?: unknown }

function parseStatus(text: string): StatusJson | null {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' ? value as StatusJson : null;
  } catch {
    return null;
  }
}

/** Whether Tailscale is installed and signed in, and this machine's name on the tailnet. */
export async function tailscaleStatus(deps: TailscaleDeps = defaultTailscaleDeps): Promise<TailscaleStatus> {
  const program = await deps.find();
  if (!program) return { state: 'not-installed', problem: NOT_INSTALLED() };
  const result = await deps.run(program, ['status', '--json'], { timeoutMs: STATUS_TIMEOUT_MS });
  if (result.startError) return { state: 'not-installed', problem: { ...NOT_INSTALLED(), detail: result.startError } };
  const status = parseStatus(result.stdout);
  const backend = status?.BackendState;
  const dnsName = status?.Self?.DNSName?.replace(/\.$/, '').toLowerCase();
  if (!status || backend !== 'Running' || !dnsName) {
    return {
      state: 'signed-out',
      program,
      problem: fleetProblem('PEER_UNREACHABLE', backend === 'NeedsLogin' || backend === 'NoState'
        ? 'Tailscale is installed but not signed in.'
        : 'Tailscale is not running on this computer.', {
        detail: backend ? `Tailscale says: ${backend}.` : words(result) || `tailscale status ended with ${result.code ?? 'no code'}.`,
        action: 'Open Tailscale, sign in and connect, then turn this on again.',
      }),
    };
  }
  const certs = Array.isArray(status.CertDomains) ? status.CertDomains.filter((entry): entry is string => typeof entry === 'string') : [];
  return { state: 'ready', program, self: { dnsName, httpsReady: certs.length > 0 } };
}

/** What `tailscale serve status --json` says each HTTPS port serves at `/`; null when the answer cannot be read. */
export function parseServeStatus(text: string, dnsName: string): TailscaleServeEntry[] | null {
  let status: { TCP?: Record<string, { HTTPS?: boolean }>; Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }> } | null;
  try {
    status = JSON.parse(text.trim() || '{}') as typeof status;
  } catch {
    return null;
  }
  if (!status || typeof status !== 'object' || Array.isArray(status)) return null;
  const entries: TailscaleServeEntry[] = [];
  for (const [port, entry] of Object.entries(status.TCP ?? {})) {
    if (!entry?.HTTPS) continue;
    const web = status.Web?.[`${dnsName}:${port}`];
    entries.push({ httpsPort: Number(port), ...(web?.Handlers?.['/']?.Proxy ? { target: web.Handlers['/'].Proxy } : {}) });
  }
  return entries;
}

const UNKNOWN_SERVES = (said: string, change: string): FleetProblem => fleetProblem('PEER_UNREACHABLE', 'Tailscale did not say what it already shares, so FLUJO changed nothing.', {
  detail: said,
  action: `FLUJO asks again within a few minutes and then ${change}. Check that Tailscale is connected.`,
});

/** What Tailscale serves now, or the problem when it did not answer readably (then nothing may be changed). */
async function currentServes(program: string, dnsName: string, deps: TailscaleDeps, change: string): Promise<{ entries: TailscaleServeEntry[] } | { problem: FleetProblem }> {
  const current = await deps.run(program, ['serve', 'status', '--json'], { timeoutMs: STATUS_TIMEOUT_MS });
  const entries = current.code === 0 && !current.timedOut ? parseServeStatus(current.stdout, dnsName) : null;
  if (entries) return { entries };
  const said = words(current) || (current.timedOut
    ? `tailscale serve status did not answer within ${STATUS_TIMEOUT_MS / 1000} seconds.`
    : current.code === 0 ? 'tailscale serve status answered with something FLUJO cannot read.' : `tailscale serve status ended with ${current.code ?? 'no code'}.`);
  return { problem: UNKNOWN_SERVES(said, change) };
}

export function tailnetAddress(dnsName: string, httpsPort: number): string {
  return httpsPort === 443 ? `https://${dnsName}` : `https://${dnsName}:${httpsPort}`;
}

const ENABLE_LINK = /https:\/\/login\.tailscale\.com\/\S+/;

export type ServeResult =
  | { ok: true; httpsPort: number; address: string; problem?: FleetProblem }
  | { ok: false; problem: FleetProblem };

/** The serve entry FLUJO added before (kept in reach.json). */
export interface OwnedServe { httpsPort: number; target: string }

/**
 * Points the tailnet HTTPS name at `target` (the listener). Keeps the entry FLUJO added before (`owned`), and never
 * takes a port the person serves something else on. When Tailscale does not say what it shares, FLUJO changes
 * nothing: its own entry for this same listener stays in use and the answer carries the problem.
 */
export async function serveOverTailscale(target: string, owned: OwnedServe | undefined, deps: TailscaleDeps = defaultTailscaleDeps): Promise<ServeResult> {
  const status = await tailscaleStatus(deps);
  if (status.state !== 'ready') return { ok: false, problem: status.problem };
  const { program, self } = status;
  const serves = await currentServes(program, self.dnsName, deps, 'shares this FLUJO');
  if ('problem' in serves) {
    return owned?.target === target
      ? { ok: true, httpsPort: owned.httpsPort, address: tailnetAddress(self.dnsName, owned.httpsPort), problem: serves.problem }
      : { ok: false, problem: serves.problem };
  }
  const { entries } = serves;
  const ownedPort = owned?.httpsPort;
  const already = entries.find(entry => entry.target === target);
  if (already) return { ok: true, httpsPort: already.httpsPort, address: tailnetAddress(self.dnsName, already.httpsPort) };
  const taken = new Set(entries.filter(entry => entry.httpsPort !== ownedPort).map(entry => entry.httpsPort));
  const httpsPort = ownedPort && !taken.has(ownedPort) ? ownedPort : HTTPS_PORTS.find(port => !taken.has(port));
  if (!httpsPort) {
    return {
      ok: false,
      problem: fleetProblem('MACHINE_BUSY', 'Tailscale already serves other things on every port FLUJO could use.', {
        detail: `In use: ${[...taken].join(', ')}.`,
        action: 'Free one of the ports 443, 8443 or 10000 in "tailscale serve", then turn this on again.',
      }),
    };
  }
  const result = await deps.run(program, ['serve', '--bg', `--https=${httpsPort}`, target], { timeoutMs: SERVE_TIMEOUT_MS });
  const said = words(result);
  if (result.code === 0 && !result.timedOut) return { ok: true, httpsPort, address: tailnetAddress(self.dnsName, httpsPort) };
  const enable = ENABLE_LINK.exec(`${result.stdout}\n${result.stderr}`)?.[0];
  if (enable || !self.httpsReady) {
    return {
      ok: false,
      problem: fleetProblem('PEER_REFUSED', 'Your tailnet does not allow HTTPS sharing yet.', {
        detail: said || 'Tailscale has no HTTPS certificates for this tailnet.',
        action: 'Open the link, allow Serve and HTTPS certificates for your tailnet, then turn this on again.',
        href: enable ?? 'https://login.tailscale.com/admin/dns',
      }),
    };
  }
  if (/access denied|permission|operator/i.test(said)) {
    return {
      ok: false,
      problem: fleetProblem('PEER_REFUSED', 'Tailscale did not let FLUJO share this computer.', {
        detail: said,
        action: 'Run "sudo tailscale set --operator=$USER" once on this computer, then turn this on again.',
      }),
    };
  }
  return {
    ok: false,
    problem: fleetProblem('PEER_REFUSED', 'Tailscale could not share this FLUJO.', {
      detail: said || (result.timedOut ? `tailscale serve did not finish within ${SERVE_TIMEOUT_MS / 1000} seconds.` : `tailscale serve ended with ${result.code ?? 'no code'}.`),
      action: 'Check that Tailscale is connected, then turn this on again.',
    }),
  };
}

/**
 * Removes the serve entry FLUJO added on `httpsPort`, and only while Tailscale says it still points at `target`. When
 * Tailscale does not say what it serves, nothing is changed and the problem says FLUJO tries again.
 */
export async function stopServingOverTailscale(httpsPort: number, target: string, deps: TailscaleDeps = defaultTailscaleDeps): Promise<FleetProblem | null> {
  const status = await tailscaleStatus(deps);
  if (status.state === 'not-installed') return null;
  if (status.state !== 'ready') {
    return fleetProblem('PEER_UNREACHABLE', 'Tailscale is not connected, so FLUJO cannot stop sharing this FLUJO yet.', {
      detail: status.problem.detail,
      action: 'FLUJO tries again on its own. Open Tailscale and connect so it can.',
    });
  }
  const program = status.program;
  const serves = await currentServes(program, status.self.dnsName, deps, `stops sharing it on port ${httpsPort}`);
  if ('problem' in serves) return serves.problem;
  if (serves.entries.find(item => item.httpsPort === httpsPort)?.target !== target) return null;
  const result = await deps.run(program, ['serve', `--https=${httpsPort}`, 'off'], { timeoutMs: SERVE_TIMEOUT_MS });
  if (result.code === 0 && !result.timedOut) return null;
  return fleetProblem('PEER_REFUSED', 'Tailscale did not stop sharing this FLUJO.', {
    detail: words(result) || `tailscale serve ended with ${result.code ?? 'no code'}.`,
    action: `Run "tailscale serve --https=${httpsPort} off" on this computer.`,
  });
}
