import type { MCPServerConfig } from '@/shared/types/mcp';
import { compareNames } from '@/utils/shared/compareNames';
import { missingRequiredValues } from '@/utils/mcp/values';
import type { AppOffer } from './offers';

export const OFFER_FILTERS = ['here', 'elsewhere', 'checked', 'noKey'] as const;
export type OfferFilter = typeof OFFER_FILTERS[number];

export const OFFER_ORDERS = ['best', 'used', 'name'] as const;
export type OfferOrder = typeof OFFER_ORDERS[number];

export const runsHere = ({ choices }: AppOffer) => choices.some(({ isHere }) => isHere);
export const runsElsewhere = ({ choices }: AppOffer) => choices.some(({ isHere }) => !isHere);

const FITS: Record<OfferFilter, (offer: AppOffer) => boolean> = {
  here: runsHere,
  elsewhere: runsElsewhere,
  checked: ({ isUnverified }) => isUnverified === false,
  noKey: ({ choices }) => choices.some(({ config }) => !missingRequiredValues(config as MCPServerConfig).length),
};
const PLACES: readonly OfferFilter[] = ['here', 'elsewhere'];

/** Those with one of the chosen places and everything else that is chosen. The best fit comes as the market sorts it. */
export function offersFor(offers: readonly AppOffer[], wanted: readonly OfferFilter[], order: OfferOrder): readonly AppOffer[] {
  const places = wanted.filter(one => PLACES.includes(one));
  const rest = wanted.filter(one => !PLACES.includes(one));
  const found = offers.filter(offer => (!places.length || places.some(one => FITS[one](offer))) && rest.every(one => FITS[one](offer)));
  if (order === 'name') return found.toSorted((a, b) => compareNames(a.title, b.title));
  if (order === 'used') return found.toSorted((a, b) => (b.downloads ?? 0) - (a.downloads ?? 0) || (b.stars ?? 0) - (a.stars ?? 0));
  return found;
}
