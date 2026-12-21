import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import type { FleetCloudflareMode, FleetProblem } from '@/shared/types/fleet';
import { createLogger } from '@/utils/logger';
import { killProcessTree } from '@/utils/process/killProcessTree';
import { fleetProblem } from './errors';
import { findProgram } from './programCheck';

const log = createLogger('backend/services/fleet/cloudflared');

/**
 * "Reach this FLUJO through a Cloudflare tunnel" (docs/features/fleet.md, "Routes between machines"). FLUJO starts
 * the person's own `cloudflared` and keeps it running: a quick tunnel (`cloudflared tunnel --url
 * http://127.0.0.1:<listener port>`, a new trycloudflare.com address on every start) or the person's own named
 * tunnel (`cloudflared tunnel run` with its token, at the host name they routed to the listener). It points only at
 * the protocol-only listener. A tunnel that stops is started again with a growing pause; FLUJO never downloads
 * cloudflared itself.
 */

const QUICK_ADDRESS = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;
const CONNECTED = /Registered tunnel connection|Connection [0-9a-f-]+ registered/i;
const KEEP_LINES = 40;
const HEALTHY_AFTER_MS = 2 * 60_000;
const MAX_BACKOFF_MS = 5 * 60_000;
const STOP_GRACE_MS = 5_000;
const WELL_KNOWN = process.platform === 'win32'
  ? [
    path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'cloudflared', 'cloudflared.exe'),
    path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'cloudflared', 'cloudflared.exe'),
  ]
  : ['/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared', '/usr/bin/cloudflared'];

export const CLOUDFLARED_INSTALL_ACTION = process.platform === 'win32'
  ? 'Install it with "winget install --id Cloudflare.cloudflared" (or from Cloudflare\'s download page), then turn this on again.'
  : process.platform === 'darwin'
    ? 'Install it with "brew install cloudflared" (or from Cloudflare\'s download page), then turn this on again.'
    : 'Install it from Cloudflare\'s download page (or your package manager), then turn this on again.';
export const CLOUDFLARED_DOWNLOADS = 'https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/';

/** cloudflared from the setting, `FLUJO_CLOUDFLARED`, the PATH or where its installers put it; null when missing. */
export async function findCloudflared(configured: string | undefined, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  for (const candidate of [configured, env.FLUJO_CLOUDFLARED]) {
    if (candidate?.trim()) return findProgram(candidate.trim(), env);
  }
  const onPath = await findProgram('cloudflared', env);
  if (onPath) return onPath;
  for (const candidate of WELL_KNOWN) {
    const found = await findProgram(candidate, env);
    if (found) return found;
  }
  return null;
}

export function cloudflaredMissing(configured?: string): FleetProblem {
  return fleetProblem('PROGRAM_MISSING', 'cloudflared, Cloudflare\'s tunnel program, is not on this computer.', {
    ...(configured ? { detail: `Nothing runs at ${configured}.` } : {}),
    action: CLOUDFLARED_INSTALL_ACTION,
    href: CLOUDFLARED_DOWNLOADS,
  });
}

export interface TunnelPlan {
  mode: FleetCloudflareMode;
  program: string;
  /** The listener's port on 127.0.0.1. */
  port: number;
  /** Named tunnel. */
  token?: string;
  hostname?: string;
}

export type TunnelState = 'starting' | 'on' | 'restarting' | 'failed' | 'off';

export interface TunnelStatus {
  state: TunnelState;
  address?: string;
  restarts: number;
  problem?: FleetProblem;
}

export type Spawner = (program: string, args: readonly string[], env: NodeJS.ProcessEnv) => ChildProcess;

const defaultSpawner: Spawner = (program, args, env) => spawn(program, [...args], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });

export function tunnelArgs(plan: TunnelPlan): string[] {
  return plan.mode === 'quick'
    ? ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${plan.port}`]
    : ['tunnel', '--no-autoupdate', 'run'];
}

/** Waits a growing pause after the n-th failure in a row: 2 s, 4 s, … up to 5 minutes. */
export function tunnelBackoffMs(failures: number): number {
  return Math.min(MAX_BACKOFF_MS, 2_000 * 2 ** Math.max(0, failures - 1));
}

/** Keeps one cloudflared running for `plan` until `stop()`; reports its address and state through `onChange`. */
export class TunnelSupervisor {
  private child?: ChildProcess;
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private failures = 0;
  private startedAt = 0;
  private lines: string[] = [];
  private readonly current: TunnelStatus = { state: 'starting', restarts: 0 };
  private readonly exitHook = () => { this.child?.kill(); };

  constructor(
    private readonly plan: TunnelPlan,
    private readonly onChange: (status: TunnelStatus) => void,
    private readonly spawner: Spawner = defaultSpawner,
  ) {
    process.once('exit', this.exitHook);
    this.start();
  }

  status(): TunnelStatus {
    return { ...this.current };
  }

  private update(change: Partial<TunnelStatus>): void {
    Object.assign(this.current, change);
    if (change.problem === undefined && 'problem' in change) delete this.current.problem;
    this.onChange(this.status());
  }

  private start(): void {
    if (this.stopped) return;
    this.lines = [];
    this.startedAt = Date.now();
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.TUNNEL_TOKEN;
    if (this.plan.mode === 'named') env.TUNNEL_TOKEN = this.plan.token ?? '';
    let child: ChildProcess;
    try {
      child = this.spawner(this.plan.program, tunnelArgs(this.plan), env);
    } catch (error) {
      this.failed(error instanceof Error ? error.message : String(error));
      return;
    }
    this.child = child;
    const named = this.plan.mode === 'named' && this.plan.hostname ? `https://${this.plan.hostname}` : undefined;
    const read = (chunk: Buffer | string) => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (!line.trim()) continue;
        this.lines.push(line.trim().slice(0, 400));
        if (this.lines.length > KEEP_LINES) this.lines.shift();
        const quick = this.plan.mode === 'quick' ? QUICK_ADDRESS.exec(line)?.[0] : undefined;
        if (quick && quick !== this.current.address) this.current.address = quick;
        if (CONNECTED.test(line) && this.current.state !== 'on') {
          const address = this.plan.mode === 'quick' ? this.current.address : named;
          if (address) this.update({ state: 'on', address, problem: undefined });
        }
      }
    };
    child.stdout?.on('data', read);
    child.stderr?.on('data', read);
    child.once('error', error => this.exited(child, `cloudflared could not start: ${error.message}`));
    child.once('exit', (code, signal) => this.exited(child, `cloudflared stopped (${signal ?? `exit code ${code}`}).`));
  }

  private exited(child: ChildProcess, why: string): void {
    if (this.child !== child) return;
    this.child = undefined;
    if (this.stopped) return;
    if (Date.now() - this.startedAt > HEALTHY_AFTER_MS) this.failures = 0;
    this.failed(why);
  }

  private failed(why: string): void {
    this.failures += 1;
    const said = this.lines.filter(line => /ERR|error|failed|unauthorized|invalid/i.test(line)).slice(-4).join(' | ');
    const delay = tunnelBackoffMs(this.failures);
    const problem = fleetProblem('PEER_UNREACHABLE', 'The Cloudflare tunnel stopped.', {
      detail: [why, said].filter(Boolean).join(' '),
      action: this.plan.mode === 'named'
        ? `FLUJO starts it again in ${Math.round(delay / 1000)} seconds. If it keeps stopping, check the tunnel token and that the host name points at http://localhost:${this.plan.port} in Cloudflare.`
        : `FLUJO starts it again in ${Math.round(delay / 1000)} seconds.`,
    });
    log.warn(`Cloudflare tunnel: ${problem.detail}`);
    this.update({ state: 'restarting', address: undefined, problem, restarts: this.current.restarts + (this.failures > 0 ? 1 : 0) });
    this.timer = setTimeout(() => this.start(), delay);
    this.timer.unref?.();
  }

  /** Stops cloudflared (bounded) and never starts it again. */
  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    process.off('exit', this.exitHook);
    const child = this.child;
    this.child = undefined;
    this.current.state = 'off';
    this.current.address = undefined;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => {
        killProcessTree(child);
        resolve();
      }, STOP_GRACE_MS);
      timer.unref?.();
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill();
    });
  }
}
