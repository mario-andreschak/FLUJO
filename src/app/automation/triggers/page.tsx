import { Suspense } from 'react';
import { Box } from '@mui/material';
import AutomationsPage from '@/frontend/components/automations/AutomationsPage';
import Spinner from '@/frontend/components/shared/Spinner';

export const dynamic = 'force-dynamic';

export default function Page() {
  return (
    <Box sx={{ p: { xs: 2, md: 3, lg: 4 } }}>
      <Suspense fallback={<Spinner />}>
        <AutomationsPage />
      </Suspense>
    </Box>
  );
}
