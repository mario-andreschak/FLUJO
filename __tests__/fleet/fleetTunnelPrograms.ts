import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Spawner } from '@/backend/services/fleet/cloudflared';
import { runProgram } from '@/backend/services/fleet/programRun';
import type { TailscaleDeps } from '@/backend/services/fleet/tailscale';

/**
 * Stand-ins for the tailscale and cloudflared command lines (neither is installed on every test computer). Each is a
 * small Node script that answers like the real program and keeps its state in a JSON file, so tests can see what
 * FLUJO asked it to do.
 */

const FAKE_TAILSCALE = String.raw`
const fs = require('node:fs');
const file = process.env.FAKE_TAILSCALE_STATE;
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
const args = process.argv.slice(2);
state.calls.push(args);
const save = () => fs.writeFileSync(file, JSON.stringify(state));
const dns = state.dnsName.replace(/\.$/, '');
if (args[0] === 'status' && args[1] === '--json') {
  save();
  process.stdout.write(JSON.stringify({ BackendState: state.backend, Self: { DNSName: state.dnsName }, CertDomains: state.certs ? [dns] : null }));
  process.exit(0);
}
if (args[0] === 'serve' && args[1] === 'status') {
  save();
  if (state.serveStatusFails) {
    process.stderr.write('failed to connect to local tailscaled; it may not be running');
    process.exit(1);
  }
  const TCP = {}; const Web = {};
  for (const [port, target] of Object.entries(state.serve)) {
    TCP[port] = { HTTPS: true };
    Web[dns + ':' + port] = { Handlers: { '/': { Proxy: target } } };
  }
  process.stdout.write(JSON.stringify(Object.keys(TCP).length ? { TCP, Web } : {}));
  process.exit(0);
}
if (args[0] === 'serve') {
  const https = args.find(arg => arg.startsWith('--https='));
  const port = https ? https.slice('--https='.length) : '443';
  if (args.at(-1) === 'off') {
    delete state.serve[port];
    save();
    process.exit(0);
  }
  if (state.enableUrl) {
    save();
    process.stderr.write('Serve is not enabled on your tailnet.\nTo enable, visit:\n\n         ' + state.enableUrl + '\n');
    process.exit(1);
  }
  state.serve[port] = args.at(-1);
  save();
  process.stdout.write('Available within your tailnet:\n\nhttps://' + dns + '/\n|-- proxy ' + args.at(-1) + '\n');
  process.exit(0);
}
save();
process.stderr.write('unknown command');
process.exit(2);
`;

const FAKE_CLOUDFLARED = String.raw`
const fs = require('node:fs');
const args = process.argv.slice(2);
const file = process.env.FAKE_CLOUDFLARED_STATE;
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
state.starts.push({ args, token: Boolean(process.env.TUNNEL_TOKEN), pid: process.pid });
fs.writeFileSync(file, JSON.stringify(state));
const say = line => process.stderr.write(new Date().toISOString() + ' ' + line + '\n');
const crash = state.crashFirst && state.starts.length === 1;
setTimeout(() => {
  if (args.includes('run') && !process.env.TUNNEL_TOKEN) {
    say('ERR Provided Tunnel token is not valid.');
    process.exit(1);
  }
  if (args.includes('--url')) {
    say('INF Requesting new quick Tunnel on trycloudflare.com...');
    say('INF +--------------------------------------------------------------------------------------------+');
    say('INF |  https://' + (state.names[state.starts.length - 1] || 'fake-words') + '.trycloudflare.com                                   |');
  }
  if (crash) {
    say('ERR failed to connect to the edge error="connection refused"');
    process.exit(1);
  }
  say('INF Registered tunnel connection connIndex=0 connection=0f0f event=0 ip=198.41.200.13 location=fra01 protocol=quic');
  setInterval(() => undefined, 60000);
}, 100);
`;

export interface FakeTailscaleState {
  backend: string;
  dnsName: string;
  certs: boolean;
  serve: Record<string, string>;
  enableUrl?: string;
  /** `tailscale serve status` fails, as when the Tailscale service answers too slowly. */
  serveStatusFails?: boolean;
  calls: string[][];
}

export interface FakeCloudflaredState {
  crashFirst?: boolean;
  names: string[];
  starts: Array<{ args: string[]; token: boolean; pid: number }>;
}

export interface FakePrograms {
  dir: string;
  tailscale: TailscaleDeps;
  cloudflared: Spawner;
  setTailscale(state: Partial<FakeTailscaleState>): Promise<void>;
  tailscaleState(): Promise<FakeTailscaleState>;
  setCloudflared(state: Partial<FakeCloudflaredState>): Promise<void>;
  cloudflaredState(): Promise<FakeCloudflaredState>;
  remove(): Promise<void>;
}

export async function makeFakePrograms(): Promise<FakePrograms> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-fleet-fake-cli-'));
  const tailscaleScript = path.join(dir, 'tailscale.cjs');
  const cloudflaredScript = path.join(dir, 'cloudflared.cjs');
  const tailscaleFile = path.join(dir, 'tailscale.json');
  const cloudflaredFile = path.join(dir, 'cloudflared.json');
  await fs.writeFile(tailscaleScript, FAKE_TAILSCALE);
  await fs.writeFile(cloudflaredScript, FAKE_CLOUDFLARED);
  const read = async <T>(file: string): Promise<T> => JSON.parse(await fs.readFile(file, 'utf8')) as T;
  const setTailscale = async (state: Partial<FakeTailscaleState>) => {
    await fs.writeFile(tailscaleFile, JSON.stringify({ backend: 'Running', dnsName: 'box.tail1234.ts.net.', certs: true, serve: {}, calls: [], ...state }));
  };
  const setCloudflared = async (state: Partial<FakeCloudflaredState>) => {
    await fs.writeFile(cloudflaredFile, JSON.stringify({ names: [], starts: [], ...state }));
  };
  await setTailscale({});
  await setCloudflared({});
  return {
    dir,
    tailscale: {
      find: async () => tailscaleScript,
      run: (program, args, options) => runProgram(process.execPath, [program, ...args], { ...options, env: { ...process.env, FAKE_TAILSCALE_STATE: tailscaleFile } }),
    },
    cloudflared: (_program, args, env) => spawn(process.execPath, [cloudflaredScript, ...args], {
      env: { ...env, FAKE_CLOUDFLARED_STATE: cloudflaredFile }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    }),
    setTailscale,
    tailscaleState: () => read<FakeTailscaleState>(tailscaleFile),
    setCloudflared,
    cloudflaredState: () => read<FakeCloudflaredState>(cloudflaredFile),
    remove: async () => {
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}

export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
