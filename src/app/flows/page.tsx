import { Suspense } from 'react';
import { Box } from '@mui/material';
import AgentsPage from '@/frontend/components/Agents/AgentsPage';
import Spinner from '@/frontend/components/shared/Spinner';

export const dynamic = 'force-dynamic';

export default function FlowsPage() {
  return (
    <Box sx={{ p: { xs: 2, md: 3, lg: 4 } }}>
      <Suspense fallback={<Spinner />}>
        <AgentsPage />
      </Suspense>
    </Box>
  );
}
