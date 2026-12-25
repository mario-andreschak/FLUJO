import type { TranslationKey } from '@/frontend/i18n/messages';
import type { FleetOffers, FleetScope, FleetUseKind } from '@/shared/types/fleet';

/** One thing another machine offers. */
export interface Offer {
  kind: FleetUseKind;
  /** What `POST .../use` takes as `id`: the model or agent id, or the app's name. */
  id: string;
  name: string;
  isDefault?: boolean;
  /** Apps switched off on that machine can still be added; they work once switched on there. */
  off?: boolean;
}

export interface OfferSection {
  kind: 'models' | 'agents' | 'tools';
  title: TranslationKey;
  /** What that machine must allow. */
  scope: FleetScope;
  offers: Offer[];
}

/** A machine's offers (`GET /api/fleet/directory`) by kind; the one it uses by default comes first. */
export function offerSections(offers: FleetOffers | undefined): OfferSection[] {
  const inOrder = (a: Offer, b: Offer) => Number(b.isDefault ?? false) - Number(a.isDefault ?? false) || a.name.localeCompare(b.name);
  return [
    { kind: 'models', title: 'machines.has.models', scope: 'models', offers: (offers?.models ?? []).map(({ id, name }): Offer => ({ kind: 'model', id, name })).sort(inOrder) },
    {
      kind: 'agents', title: 'machines.has.agents', scope: 'models',
      offers: (offers?.agents ?? []).map(({ id, name, isDefault }): Offer => ({ kind: 'agent', id, name, ...(isDefault ? { isDefault } : {}) })).sort(inOrder),
    },
    {
      kind: 'tools', title: 'machines.has.apps', scope: 'tools',
      offers: (offers?.tools ?? []).map(({ name, enabled }): Offer => ({ kind: 'tool-server', id: name, name, ...(enabled ? {} : { off: true }) })).sort(inOrder),
    },
  ];
}
