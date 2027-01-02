import { useI18n } from '@/frontend/contexts/I18nContext';
import type { AppOffer } from './offers';
import { runsElsewhere, runsHere } from './offerFilter';

/** How well known an offer is, where it runs and whether somebody checked its maker. */
export function useOfferFacts(offer: AppOffer): string {
  const { t, tp, formatNumber } = useI18n();
  const { downloads, stars, isUnverified, choices } = offer;
  return [
    downloads ? tp('apps.offer.downloads', downloads, { number: formatNumber(downloads) }) : undefined,
    stars ? tp('apps.offer.stars', stars, { number: formatNumber(stars) }) : undefined,
    runsHere(offer) ? t('apps.offer.here') : undefined,
    runsElsewhere(offer) ? t('apps.offer.elsewhere') : undefined,
    choices.length && isUnverified === false ? t('apps.offer.checked') : undefined,
  ].filter(Boolean).join(' · ');
}
