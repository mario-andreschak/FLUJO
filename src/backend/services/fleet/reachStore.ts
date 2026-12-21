import type { FleetCardPower, FleetCloudflareMode, FleetReachPatch, FleetReachSettingsView } from '@/shared/types/fleet';
import { FleetError } from './errors';
import { openFleetSecret, sealFleetSecret } from './sealing';
import { inFleetQueue, readFleetFile, writeFleetFile } from './store';

/**
 * `<data>/fleet/reach.json`: how other FLUJOs may reach this one (installation-wide, never inside a workspace), and
 * what FLUJO set up for it, so it can be undone: the listener's port, the Tailscale serve entry FLUJO added, the
 * addresses linked machines have heard about. The Cloudflare tunnel token is sealed with the machine's sealing key.
 */

export const REACH_FILE = 'reach.json';

export interface ReachFile {
  version: 1;
  network: boolean;
  tailscale: boolean;
  cloudflare: {
    enabled: boolean;
    mode: FleetCloudflareMode;
    hostname?: string;
    tokenSealed?: string;
    program?: string;
  };
  /** The listener's port, kept so this machine's addresses stay the same across restarts. */
  port?: number;
  /** The `tailscale serve` entry FLUJO added (removed again when the setting goes off). */
  tailscaleServe?: { httpsPort: number; target: string };
  /** Addresses the machine that manages this one said it is reachable at, per telling machine. */
  told?: Record<string, { address: string; at: string }>;
  /** Per linked machine: the addresses it last heard about from here (joined), so each hears every change once. */
  delivered?: Record<string, string>;
  /** Per managed machine: the provider address this machine last told it about. */
  toldMachines?: Record<string, string>;
  /** How the machine that manages this one set it to run, and which machine said so. */
  toldPower?: FleetCardPower & { by: string; at: string };
  /** Per managed machine: the power mode this machine last told it about. */
  toldPowers?: Record<string, string>;
}

export const DEFAULT_REACH: ReachFile = { version: 1, network: false, tailscale: false, cloudflare: { enabled: false, mode: 'quick' } };

function normalized(value: Partial<ReachFile> | undefined): ReachFile {
  const cloudflare: Partial<ReachFile['cloudflare']> = value?.cloudflare ?? {};
  return {
    ...DEFAULT_REACH,
    ...value,
    version: 1,
    network: value?.network === true,
    tailscale: value?.tailscale === true,
    cloudflare: {
      enabled: cloudflare.enabled === true,
      mode: cloudflare.mode === 'named' ? 'named' : 'quick',
      ...(typeof cloudflare.hostname === 'string' && cloudflare.hostname ? { hostname: cloudflare.hostname } : {}),
      ...(typeof cloudflare.tokenSealed === 'string' && cloudflare.tokenSealed ? { tokenSealed: cloudflare.tokenSealed } : {}),
      ...(typeof cloudflare.program === 'string' && cloudflare.program ? { program: cloudflare.program } : {}),
    },
  };
}

const parse = (value: unknown): Partial<ReachFile> | null =>
  value && typeof value === 'object' && (value as { version?: unknown }).version === 1 ? value as Partial<ReachFile> : null;

export async function readReach(): Promise<ReachFile> {
  return normalized((await readFleetFile(REACH_FILE, parse)) ?? undefined);
}

/** Changes reach.json; changes run one after another across every module copy in this process. */
export function changeReach<R>(change: (file: ReachFile) => { file: ReachFile; result: R } | Promise<{ file: ReachFile; result: R }>): Promise<R> {
  return inFleetQueue(REACH_FILE, async () => {
    const { file, result } = await change(await readReach());
    await writeFleetFile(REACH_FILE, file);
    return result;
  });
}

export function settingsView(file: ReachFile): FleetReachSettingsView {
  return {
    network: file.network,
    tailscale: file.tailscale,
    cloudflare: {
      enabled: file.cloudflare.enabled,
      mode: file.cloudflare.mode,
      ...(file.cloudflare.hostname ? { hostname: file.cloudflare.hostname } : {}),
      tokenSaved: Boolean(file.cloudflare.tokenSealed),
      ...(file.cloudflare.program ? { program: file.cloudflare.program } : {}),
    },
  };
}

const HOSTNAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

function invalid(message: string, detail?: string): FleetError {
  return FleetError.of('INVALID_REQUEST', message, detail ? { detail } : {});
}

/** Reads `PATCH /api/fleet/reach` as a `FleetReachPatch`, or says what is wrong in plain words. */
export function parseReachPatch(value: Record<string, unknown>): FleetReachPatch {
  const patch: FleetReachPatch = {};
  for (const key of Object.keys(value)) {
    if (!['network', 'tailscale', 'cloudflare'].includes(key)) throw invalid(`"${key}" is not a reach setting.`);
  }
  if (value.network !== undefined) {
    if (typeof value.network !== 'boolean') throw invalid('"network" is on (true) or off (false).');
    patch.network = value.network;
  }
  if (value.tailscale !== undefined) {
    if (typeof value.tailscale !== 'boolean') throw invalid('"tailscale" is on (true) or off (false).');
    patch.tailscale = value.tailscale;
  }
  if (value.cloudflare !== undefined) {
    const cloudflare = value.cloudflare as Record<string, unknown> | null;
    if (!cloudflare || typeof cloudflare !== 'object' || Array.isArray(cloudflare)) throw invalid('"cloudflare" is an object.');
    const out: NonNullable<FleetReachPatch['cloudflare']> = {};
    if (cloudflare.enabled !== undefined) {
      if (typeof cloudflare.enabled !== 'boolean') throw invalid('"cloudflare.enabled" is true or false.');
      out.enabled = cloudflare.enabled;
    }
    if (cloudflare.mode !== undefined) {
      if (cloudflare.mode !== 'quick' && cloudflare.mode !== 'named') throw invalid('A Cloudflare tunnel is "quick" or "named".');
      out.mode = cloudflare.mode;
    }
    if (cloudflare.hostname !== undefined) {
      const hostname = typeof cloudflare.hostname === 'string'
        ? cloudflare.hostname.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase()
        : null;
      if (hostname === null || (hostname !== '' && !HOSTNAME.test(hostname))) {
        throw invalid('The public host name is a name like flujo.example.com.', String(cloudflare.hostname).slice(0, 200));
      }
      out.hostname = hostname;
    }
    if (cloudflare.token !== undefined) {
      if (typeof cloudflare.token !== 'string' || cloudflare.token.length > 4096 || /\s/.test(cloudflare.token.trim())) {
        throw invalid('The tunnel token is the long text Cloudflare shows for "cloudflared tunnel run --token".');
      }
      out.token = cloudflare.token.trim();
    }
    if (cloudflare.program !== undefined) {
      if (typeof cloudflare.program !== 'string' || cloudflare.program.length > 1024 || /[\u0000-\u001f]/.test(cloudflare.program)) {
        throw invalid('The place of cloudflared is a file path.');
      }
      out.program = cloudflare.program.trim();
    }
    patch.cloudflare = out;
  }
  return patch;
}

/** Applies `patch` to the settings file; the token is sealed before it is written. */
export async function saveReachPatch(patch: FleetReachPatch): Promise<ReachFile> {
  const sealed = patch.cloudflare?.token ? await sealFleetSecret(patch.cloudflare.token) : undefined;
  return changeReach(file => {
    const next: ReachFile = structuredClone(file);
    if (patch.network !== undefined) next.network = patch.network;
    if (patch.tailscale !== undefined) next.tailscale = patch.tailscale;
    const cloudflare = patch.cloudflare;
    if (cloudflare) {
      if (cloudflare.mode !== undefined) next.cloudflare.mode = cloudflare.mode;
      if (cloudflare.hostname !== undefined) {
        if (cloudflare.hostname) next.cloudflare.hostname = cloudflare.hostname;
        else delete next.cloudflare.hostname;
      }
      if (cloudflare.token !== undefined) {
        if (sealed) next.cloudflare.tokenSealed = sealed;
        else delete next.cloudflare.tokenSealed;
      }
      if (cloudflare.program !== undefined) {
        if (cloudflare.program) next.cloudflare.program = cloudflare.program;
        else delete next.cloudflare.program;
      }
      if (cloudflare.enabled !== undefined) next.cloudflare.enabled = cloudflare.enabled;
    }
    if (next.cloudflare.enabled && next.cloudflare.mode === 'named' && (!next.cloudflare.tokenSealed || !next.cloudflare.hostname)) {
      throw FleetError.of('INVALID_REQUEST', 'A named tunnel needs its token and the public host name.', {
        action: 'Paste the token Cloudflare shows for your tunnel and the host name you routed to this FLUJO, or use a quick tunnel.',
      });
    }
    return { file: next, result: next };
  });
}

export async function tunnelToken(file: ReachFile): Promise<string | undefined> {
  return file.cloudflare.tokenSealed ? openFleetSecret(file.cloudflare.tokenSealed) : undefined;
}
