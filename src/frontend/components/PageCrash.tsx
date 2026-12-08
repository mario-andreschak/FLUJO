'use client';

import Link from 'next/link';
import { useEffect } from 'react';
import { Box, Button, Stack, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { createLogger } from '@/utils/logger';

const log = createLogger('frontend/components/PageCrash');

const describeCrash = (error: unknown) => error instanceof Error
  ? { message: error.message, digest: (error as Error & { digest?: string }).digest, stack: error.stack }
  : { message: String(error) };

/** The crash screen of one page: the menu and top bar stay, so the user can try again or go elsewhere. */
export default function PageCrash({ error, retry }: { error: unknown; retry: () => void }) {
  const { t } = useI18n();
  useEffect(() => {
    log.error('A page crashed while drawing', describeCrash(error));
  }, [error]);

  return (
    <Box role="alert" sx={{ p: { xs: 2, md: 6 }, maxWidth: 640, mx: 'auto', textAlign: 'center' }}>
      <Typography variant="h4" component="h1" sx={{ mb: 1.5 }}>{t('pageCrash.title')}</Typography>
      <Typography color="text.secondary" sx={{ mb: 3 }}>{t('pageCrash.body')}</Typography>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ justifyContent: 'center' }}>
        <Button variant="contained" onClick={retry}>{t('common.tryAgain')}</Button>
        <Button component={Link} href="/" variant="outlined">{t('notFound.home')}</Button>
      </Stack>
    </Box>
  );
}
