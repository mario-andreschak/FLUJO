'use client';

import { useMemo } from 'react';
import { Box, Button, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { modelTurnJsonPage } from './modelTurnJsonPage';
import { useKeyedState } from '@/frontend/hooks/useKeyedState';

export default function ModelTurnJsonPreview({ value, testId }: { value: unknown; testId?: string }) {
  const { t, formatNumber } = useI18n();
  const [page, setPage] = useKeyedState(value, 0);
  const current = useMemo(() => modelTurnJsonPage(value, page), [value, page]);
  return (
    <>
      <Box component="pre" data-testid={testId} sx={{
        m: 0, p: 1.5, maxHeight: '55vh', overflow: 'auto', whiteSpace: 'pre-wrap',
        overflowWrap: 'anywhere', fontFamily: 'var(--font-mono, ui-monospace, monospace)',
        fontSize: 12, lineHeight: 1.55, bgcolor: 'action.hover',
      }}>{current.text}</Box>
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
