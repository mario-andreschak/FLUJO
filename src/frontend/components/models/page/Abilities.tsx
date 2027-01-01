'use client';

import { Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Model } from '@/shared/types/model';

/** What an AI can do, as far as its provider says. */
export default function Abilities({ model }: { model: Model }) {
  const { t, formatList, formatNumber } = useI18n();
  const can = [
    ...(model.supportsTools === false ? [t('aiModels.ability.noApps')] : [t('aiModels.ability.apps')]),
    ...(model.visionInputCapability === 'supported' ? [t('aiModels.ability.pictures')] : []),
    ...(model.contextWindow ? [t('aiModels.ability.memory', { count: formatNumber(model.contextWindow) })] : []),
  ];
  return (
    <Typography variant="body2" color="textSecondary">
      {formatList(can)}{model.supportsTools === false && `. ${t('aiModels.notForNewChats')}`}
    </Typography>
  );
}
