import { Suspense } from 'react';
import { Box } from '@mui/material';
import AiModelsPage from '@/frontend/components/models/page/AiModelsPage';
import Spinner from '@/frontend/components/shared/Spinner';

export const dynamic = 'force-dynamic'; // Ensure dynamic rendering

export default function ModelsPage() {
  return (
    <Box data-tour="models-overview" sx={{ p: { xs: 2, md: 3, lg: 4 } }}>
      <Suspense fallback={<Spinner />}>
        <AiModelsPage />
      </Suspense>
    </Box>
  );
}
