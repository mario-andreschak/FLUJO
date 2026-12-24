import { Suspense } from 'react';
import { Box } from '@mui/material';
import Spinner from '@/frontend/components/shared/Spinner';
import UsagePage from '@/frontend/components/usage/UsagePage';

export default function Usage() {
  return (
    <Box sx={{ p: { xs: 2, md: 3, lg: 4 } }}>
      <Suspense fallback={<Spinner />}>
        <UsagePage />
      </Suspense>
    </Box>
  );
}
