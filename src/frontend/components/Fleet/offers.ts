import type { TranslationKey } from '@/frontend/i18n/messages';
import type { AiPayment } from '@/shared/fleetModels';
import type { FleetOffers, FleetScope, FleetUsedHere, FleetUseKind } from '@/shared/types/fleet';

/** One thing another machine offers. */
export interface Offer {
  kind: FleetUseKind;
  /** What `POST .../use` takes as `id`: the model or agent id, or the app's name. */
  id: string;
  /** What it is known by where it is used. */
  callAs: string;
  name: string;
  isDefault?: boolean;
  payment?: AiPayment;
  /** Apps switched off on that machine can still be added; they work once switched on there. */
  off?: boolean;
  used?: FleetUsedHere;
}

export interface OfferSection {
  kind: 'models' | 'agents' | 'tools';
  title: TranslationKey;
  /** What that machine must allow. */
  scope: FleetScope;
  offers: Offer[];
}

/** A machine's offers (`GET /api/fleet/directory`) by kind, the one it uses by default first, with what is used here although it does not offer it now. */
export function offerSections(offers: FleetOffers | undefined, usedHere: readonly FleetUsedHere[] = []): OfferSection[] {
  const inOrder = (a: Offer, b: Offer) => Number(b.isDefault ?? false) - Number(a.isDefault ?? false) || a.name.localeCompare(b.name);
  const withUsed = (kind: FleetUseKind, offered: Omit<Offer, 'kind'>[]): Offer[] => {
    const used = usedHere.filter((item) => item.kind === kind);
    const offeredAs = new Set(offered.map(({ callAs }) => callAs));
    return [
      ...offered.map((offer) => ({ kind, ...offer, used: used.find(({ id }) => id === offer.callAs) })),
      ...used.filter(({ id }) => !offeredAs.has(id)).map((item) => ({ kind, id: item.id, callAs: item.id, name: item.offered, used: item })),
    ].sort(inOrder);
  };
  return [
    { kind: 'models', title: 'machines.has.models', scope: 'models', offers: withUsed('model', offers?.models ?? []) },
    { kind: 'agents', title: 'machines.has.agents', scope: 'models', offers: withUsed('agent', offers?.agents ?? []) },
    {
      kind: 'tools', title: 'machines.has.apps', scope: 'tools',
      offers: withUsed('tool-server', (offers?.tools ?? []).map(({ name, enabled }) => ({ id: name, callAs: name, name, off: !enabled }))),
    },
  ];
}
