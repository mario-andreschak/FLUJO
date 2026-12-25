import { Suspense } from 'react';
import { Box } from '@mui/material';
import AutomationsPage from '@/frontend/components/automations/AutomationsPage';
import Spinner from '@/frontend/components/shared/Spinner';
import { leadTo, type OldAddressProps } from '../../oldAddress';

export const dynamic = 'force-dynamic';

export default async function Page({ searchParams }: OldAddressProps) {
  const { view, ...others } = await searchParams;
  if (view === 'teams') leadTo('/fleet', others);
  return (
    <Box sx={{ p: { xs: 2, md: 3, lg: 4 } }}>
      <Suspense fallback={<Spinner />}>
        <AutomationsPage />
      </Suspense>
    </Box>
  );
}
