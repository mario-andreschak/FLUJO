import { Suspense } from 'react';
import { Box } from '@mui/material';
import Spinner from '@/frontend/components/shared/Spinner';
import AllNumbersPage from '@/frontend/components/usage/all/AllNumbersPage';

export default function AllNumbers() {
  return (
    <Box sx={{ p: { xs: 2, md: 3, lg: 4 } }}>
      <Suspense fallback={<Spinner />}>
        <AllNumbersPage />
      </Suspense>
    </Box>
  );
}
