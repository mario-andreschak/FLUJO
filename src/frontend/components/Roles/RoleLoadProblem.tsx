'use client';

import Link from 'next/link';
import { Alert, Box, Button, Stack } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { RolesApiError } from '@/frontend/services/roles';

export type RoleLoadProblemKind = 'missing' | 'failed';

export function roleLoadProblemKind(caught: unknown): RoleLoadProblemKind {
  return caught instanceof RolesApiError && caught.status === 404 ? 'missing' : 'failed';
}

export default function RoleLoadProblem({ kind, onRetry }: { kind: RoleLoadProblemKind; onRetry: () => void }) {
  const { t } = useI18n();
  return (
    <Box sx={{ p: { xs: 2, md: 4 }, maxWidth: 760, mx: 'auto' }}>
      <Alert severity={kind === 'missing' ? 'warning' : 'error'}>
        {t(kind === 'missing' ? 'roles.notFound' : 'roles.loadFailed')}
      </Alert>
      <Stack direction="row" sx={{ gap: 1, mt: 2 }}>
        <Button component={Link} href="/roles" variant="contained">{t('roles.back')}</Button>
        {kind === 'failed' && <Button onClick={onRetry}>{t('roles.retry')}</Button>}
      </Stack>
    </Box>
  );
}
