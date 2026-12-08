'use client';

import Link from 'next/link';
import { Box, Button, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';

export default function NotFoundPage() {
  const { t } = useI18n();
  return (
    <Box sx={{ p: { xs: 2, md: 6 }, maxWidth: 640, mx: 'auto', textAlign: 'center' }}>
      <Typography variant="h4" component="h1" sx={{ mb: 1.5 }}>{t('notFound.title')}</Typography>
      <Typography color="text.secondary" sx={{ mb: 3 }}>{t('notFound.body')}</Typography>
      <Button component={Link} href="/" variant="contained">{t('notFound.home')}</Button>
    </Box>
  );
}
