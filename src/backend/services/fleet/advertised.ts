import type { FleetCardPower, FleetMachineCard, FleetReachAddressView } from '@/shared/types/fleet';
import { byAddressKind, fleetAddressKind } from './addressKinds';
import { installState } from './store';

/**
 * What this machine offers on its card besides FLUJO_FLEET_PUBLIC_URL: the addresses of the home-network listener,
 * Tailscale, a Cloudflare tunnel and the address the machine that manages this one told it, and how that machine set
 * it to run (sleep when idle). Kept in the install's shared state (on `globalThis`), because the runtime that finds
 * them and the routes that sign the card are separate module copies in Next.js.
 */

type Source = FleetReachAddressView['source'];

interface AdvertisedState { bySource: Map<Source, string[]>; power?: FleetCardPower; listeners: Set<() => void> }
const shared = (): AdvertisedState => installState<AdvertisedState>('advertised', () => ({ bySource: new Map(), listeners: new Set() }));

function changed(state: AdvertisedState): void {
  for (const listener of state.listeners) listener();
}

/** Replaces the addresses one source offers; listeners hear about it only when something changed. */
export function setAdvertisedAddresses(source: Source, addresses: readonly string[]): void {
  const state = shared();
  const next = [...new Set(addresses)];
  const previous = state.bySource.get(source) ?? [];
  if (previous.length === next.length && previous.every((address, index) => address === next[index])) return;
  if (next.length === 0) state.bySource.delete(source);
  else state.bySource.set(source, next);
  changed(state);
}

export function advertisedAddresses(): string[] {
  return byAddressKind([...new Set([...shared().bySource.values()].flat())]);
}

export function advertisedAddressViews(): Array<{ address: string; source: Source }> {
  return [...shared().bySource.entries()].flatMap(([source, addresses]) => addresses.map(address => ({ address, source })));
}

export function samePower(a: FleetCardPower | undefined, b: FleetCardPower | undefined): boolean {
  return a?.mode === b?.mode && a?.idleMinutes === b?.idleMinutes;
}

/** Whether two cards of one machine say the same about reaching it: its addresses and when it sleeps. */
export function sameOffer(a: FleetMachineCard, b: FleetMachineCard): boolean {
  const same = (left: readonly string[] = [], right: readonly string[] = []) => left.join(' ') === right.join(' ');
  return same(a.addresses, b.addresses) && !a.encryptedAddresses === !b.encryptedAddresses && same(a.encryptedAddresses, b.encryptedAddresses)
    && samePower(a.power, b.power);
}

/** How the card says this machine runs; only a machine that sleeps when idle says so. */
export function setAdvertisedPower(power: FleetCardPower | undefined): void {
  const state = shared();
  const next = power?.mode === 'sleep-when-idle' ? { mode: power.mode, idleMinutes: power.idleMinutes } : undefined;
  if (samePower(state.power, next)) return;
  state.power = next;
  changed(state);
}

export function advertisedPower(): FleetCardPower | undefined {
  return shared().power;
}

export function onAdvertisedChange(listener: () => void): () => void {
  shared().listeners.add(listener);
  return () => { shared().listeners.delete(listener); };
}

export function addressView(address: string, source: Source): FleetReachAddressView {
  return { address, kind: fleetAddressKind(address), source };
}

/** Forgets every advertised address and the power mode (tests). */
export function forgetAdvertisedAddresses(): void {
  shared().bySource.clear();
  shared().power = undefined;
}
