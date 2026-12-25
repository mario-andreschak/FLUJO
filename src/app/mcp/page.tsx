import { Suspense } from 'react';
import { Box } from '@mui/material';
import AppsPage from '@/frontend/components/mcp/page/AppsPage';
import Spinner from '@/frontend/components/shared/Spinner';

export const dynamic = 'force-dynamic';

export default function McpPage() {
  return (
    <Box data-tour="mcp-overview" sx={{ p: { xs: 2, md: 3, lg: 4 } }}>
      <Suspense fallback={<Spinner />}>
        <AppsPage />
      </Suspense>
    </Box>
  );
}
