import type { FleetReachAddressView } from '@/shared/types/fleet';
import { byAddressKind, fleetAddressKind } from './addressKinds';

/**
 * Addresses this machine offers on its card besides FLUJO_FLEET_PUBLIC_URL: the home-network listener, Tailscale,
 * a Cloudflare tunnel and the address the machine that manages this one told it. Kept on `globalThis`, because the
 * runtime that finds them and the routes that sign the card are separate module copies in Next.js.
 */

type Source = FleetReachAddressView['source'];

interface AdvertisedGlobals { bySource: Map<Source, string[]>; listeners: Set<() => void> }
const globals = globalThis as typeof globalThis & { __flujoFleetAdvertised?: AdvertisedGlobals };
const shared = (): AdvertisedGlobals => (globals.__flujoFleetAdvertised ??= { bySource: new Map(), listeners: new Set() });

/** Replaces the addresses one source offers; listeners hear about it only when something changed. */
export function setAdvertisedAddresses(source: Source, addresses: readonly string[]): void {
  const state = shared();
  const next = [...new Set(addresses)];
  const previous = state.bySource.get(source) ?? [];
  if (previous.length === next.length && previous.every((address, index) => address === next[index])) return;
  if (next.length === 0) state.bySource.delete(source);
  else state.bySource.set(source, next);
  for (const listener of state.listeners) listener();
}

export function advertisedAddresses(): string[] {
  return byAddressKind([...new Set([...shared().bySource.values()].flat())]);
}

export function advertisedAddressViews(): Array<{ address: string; source: Source }> {
  return [...shared().bySource.entries()].flatMap(([source, addresses]) => addresses.map(address => ({ address, source })));
}

export function onAdvertisedChange(listener: () => void): () => void {
  shared().listeners.add(listener);
  return () => { shared().listeners.delete(listener); };
}

export function addressView(address: string, source: Source): FleetReachAddressView {
  return { address, kind: fleetAddressKind(address), source };
}

/** Forgets every advertised address (tests). */
export function forgetAdvertisedAddresses(): void {
  shared().bySource.clear();
}
