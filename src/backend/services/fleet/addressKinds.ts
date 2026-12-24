import type { FleetAddressKind } from '@/shared/types/fleet';

/**
 * What kind of address a fleet address is (docs/features/fleet.md, "Routes between machines"). Pure functions, so
 * identity, the inbox and the route choice share one answer.
 */

const TAILNET_SUFFIX = '.ts.net';
const QUICK_TUNNEL_SUFFIX = '.trycloudflare.com';

function hostOf(address: string): string | null {
  try {
    return new URL(address).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    return null;
  }
}

export function isLoopbackHost(host: string): boolean {
  const name = host.replace(/^\[|\]$/g, '').toLowerCase();
  return name === 'localhost' || name === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(name);
}

function ipv4(host: string): number[] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return null;
  const parts = match.slice(1).map(Number);
  return parts.every(part => part <= 255) ? parts : null;
}

/** 10/8, 172.16/12 and 192.168/16: addresses of a home or office network. */
export function isPrivateNetworkHost(host: string): boolean {
  const parts = ipv4(host);
  if (!parts) return false;
  const [first, second] = parts;
  return first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168);
}

export function fleetAddressKind(address: string): FleetAddressKind {
  const host = hostOf(address);
  if (!host) return 'public';
  if (isLoopbackHost(host)) return 'loopback';
  if (isPrivateNetworkHost(host)) return 'network';
  if (host.endsWith(TAILNET_SUFFIX)) return 'tailnet';
  return 'public';
}

/** Cloudflare quick tunnels hold every answer until it is complete, so streams through them are read in pieces. */
export function isBufferedRoute(address: string): boolean {
  const host = hostOf(address);
  return Boolean(host && host.endsWith(QUICK_TUNNEL_SUFFIX));
}

/** An http address of a home or office network: calls to it are not encrypted. */
export function isPlainHomeAddress(address: string): boolean {
  return fleetAddressKind(address) === 'network' && !isEncryptedRoute(address);
}

/** The same home-network address for encrypted calls: the listener answers both ways on one port (listener.ts). */
export function encryptedHomeAddress(address: string): string {
  return address.replace(/^http:/i, 'https:');
}

/** Whether calls through `address` are encrypted on the way (https, or this computer itself). */
export function isEncryptedRoute(address: string): boolean {
  const kind = fleetAddressKind(address);
  if (kind === 'loopback') return true;
  return address.toLowerCase().startsWith('https:');
}

/**
 * Whether a linked machine can call this one directly. Only public addresses count: a home-network or tailnet
 * address may be out of the other machine's reach (another network, a firewall that said no), so this machine
 * still keeps its open line there and the other machine uses whichever works.
 */
export function peerReachesUs(mine: readonly string[], peer: readonly string[]): boolean {
  if (mine.some(address => fleetAddressKind(address) === 'public')) return true;
  const sameComputer = (address: string) => fleetAddressKind(address) === 'loopback';
  return mine.some(sameComputer) && peer.every(sameComputer);
}

/** Orders addresses the way a card offers them: public first, then tailnet, home network and this computer. */
export function byAddressKind(addresses: readonly string[]): string[] {
  const rank: Record<FleetAddressKind, number> = { public: 0, tailnet: 1, network: 2, loopback: 3 };
  return [...addresses].sort((a, b) => rank[fleetAddressKind(a)] - rank[fleetAddressKind(b)]);
}
