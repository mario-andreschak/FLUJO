'use client';

import { useMemo } from 'react';
import { Box, Button, Typography } from '@mui/material';
import { Raw } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { modelTurnJsonPage } from './modelTurnJsonPage';
import { useKeyedState } from '@/frontend/hooks/useKeyedState';

export default function ModelTurnJsonPreview({ value }: { value: unknown }) {
  const { t, formatNumber } = useI18n();
  const [page, setPage] = useKeyedState(value, 0);
  const current = useMemo(() => modelTurnJsonPage(value, page), [value, page]);
  return (
    <>
      <Raw scrolls text={current.text} />
      {(page > 0 || current.hasNext) && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 1.5, py: 0.5 }}>
          <Button disabled={page === 0} onClick={() => setPage(value => value - 1)}>{t('chat.details.ai.textBefore')}</Button>
          <Typography variant="caption">{t('chat.details.ai.textPage', { number: formatNumber(page + 1) })}</Typography>
          <Button disabled={!current.hasNext} onClick={() => setPage(value => value + 1)}>{t('chat.details.ai.textAfter')}</Button>
        </Box>
      )}
    </>
  );
}
