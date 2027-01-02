'use client';

import { useId } from 'react';
import { Box, ButtonBase, Typography } from '@mui/material';
import ServerLogo from '@/frontend/components/mcp/MCPServerManager/ServerLogo';
import { CutText } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { AppOffer } from './offers';
import { useOfferFacts } from './useOfferFacts';

function OfferTile({ offer, onOpen }: { offer: AppOffer; onOpen: () => void }) {
  const id = useId();
  const facts = useOfferFacts(offer);
  return (
    <ButtonBase
      aria-labelledby={`${id}-name`}
      aria-describedby={`${id}-about`}
      onClick={onOpen}
      sx={{ width: '100%', display: 'flex', alignItems: 'flex-start', gap: 1.25, p: 1.25, textAlign: 'left', border: 1, borderColor: 'divider', borderRadius: 1, '&:hover': { bgcolor: 'action.hover', borderColor: 'primary.main' } }}
    >
      <ServerLogo name={offer.title} config={{ ...offer.choices[0]?.config, source: undefined } as MCPServerConfig} size={36} />
      <Box component="span" sx={{ flex: 1, minWidth: 0 }}>
        <Typography component="span" id={`${id}-name`} sx={{ display: 'block', fontWeight: 570, overflowWrap: 'anywhere' }}>{offer.title}</Typography>
        <span id={`${id}-about`}>
          {offer.about && <CutText component="span" variant="body2" color="textSecondary" lines={2}>{offer.about}</CutText>}
          {facts && <Typography component="span" variant="caption" color="textSecondary" sx={{ display: 'block', mt: 0.5 }}>{facts}</Typography>}
        </span>
      </Box>
    </ButtonBase>
  );
}

/** Offers beside each other, as many as there is room for. */
export default function OfferTiles({ offers, onOffer }: { offers: readonly AppOffer[]; onOffer: (offer: AppOffer) => void }) {
  const { t } = useI18n();
  return (
    <Box component="ul" aria-label={t('apps.add.offers')} sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 1, gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 260px), 1fr))' }}>
      {offers.map(offer => (
        <Box component="li" key={offer.id} sx={{ display: 'flex', minWidth: 0, contentVisibility: 'auto', containIntrinsicSize: 'auto 92px' }}>
          <OfferTile offer={offer} onOpen={() => onOffer(offer)} />
        </Box>
      ))}
    </Box>
  );
}
