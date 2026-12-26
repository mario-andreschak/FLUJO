import { Box } from '@mui/material';
import AiModelsPage from '@/frontend/components/models/page/AiModelsPage';
import { WIDE_PAGE } from '@/frontend/components/ui/pageMargins';

export const dynamic = 'force-dynamic'; // Ensure dynamic rendering

export default function ModelsPage() {
  return (
    <Box data-tour="models-overview" sx={WIDE_PAGE}>
      <AiModelsPage />
    </Box>
  );
}
