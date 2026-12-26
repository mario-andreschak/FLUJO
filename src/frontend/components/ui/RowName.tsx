"use client";

import StarRounded from '@mui/icons-material/StarRounded';
import { Stack } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import CutText from './CutText';

/** What the row of a page is called, with the star of a favourite. */
export default function RowName({ children, isStarred = false }: { children: string; isStarred?: boolean }) {
  const { t } = useI18n();
  return (
    <Stack component="span" direction="row" spacing={0.75} sx={{ alignItems: 'center', fontWeight: 600 }}>
      <CutText lines={2} sx={{ fontWeight: 'inherit' }}>{children}</CutText>
      {isStarred && <StarRounded role="img" aria-label={t('ui.list.starred')} fontSize="inherit" sx={{ color: 'text.secondary' }} />}
    </Stack>
  );
}
