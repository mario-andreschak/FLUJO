import { Suspense } from 'react';
import { Box } from '@mui/material';
import Spinner from '@/frontend/components/shared/Spinner';
import UsagePage from '@/frontend/components/usage/UsagePage';
import { ForOneself } from '@/frontend/access/LookOnly';

export default function Usage() {
  return (
    <Box sx={{ p: { xs: 2, md: 3, lg: 4 } }}>
      <Suspense fallback={<Spinner />}>
        <ForOneself>
          <UsagePage />
        </ForOneself>
      </Suspense>
    </Box>
  );
}
