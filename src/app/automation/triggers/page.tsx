import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import { Box } from '@mui/material';
import AutomationsPage from '@/frontend/components/automations/AutomationsPage';
import Spinner from '@/frontend/components/shared/Spinner';
import type { OldAddressProps } from '../oldAddress';

export const dynamic = 'force-dynamic';

export default async function Page({ searchParams }: OldAddressProps) {
  if ((await searchParams).view === 'teams') redirect('/fleet');
  return (
    <Box sx={{ p: { xs: 2, md: 3, lg: 4 } }}>
      <Suspense fallback={<Spinner />}>
        <AutomationsPage />
      </Suspense>
    </Box>
  );
}
