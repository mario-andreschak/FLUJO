import { Suspense } from 'react';
import { Box } from '@mui/material';
import AiModelsPage from '@/frontend/components/models/page/AiModelsPage';
import ScrollArea from '@/frontend/components/shared/ScrollArea';
import Spinner from '@/frontend/components/shared/Spinner';

export const dynamic = 'force-dynamic'; // Ensure dynamic rendering

export default function ModelsPage() {
  return (
    <Box data-tour="models-overview" sx={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      <ScrollArea storageKey="flujo-ui:scroll:models" sx={{ p: { xs: 2, md: 3, lg: 4 }, flex: 1, width: '100%' }}>
        <Suspense fallback={<Spinner />}>
          <AiModelsPage />
        </Suspense>
      </ScrollArea>
    </Box>
  );
}
