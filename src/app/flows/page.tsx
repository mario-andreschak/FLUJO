import { Box } from '@mui/material';
import AgentsPage from '@/frontend/components/Agents/AgentsPage';
import { WIDE_PAGE } from '@/frontend/components/ui/pageMargins';

export const dynamic = 'force-dynamic';

export default function FlowsPage() {
  return (
    <Box sx={WIDE_PAGE}>
      <AgentsPage />
    </Box>
  );
}
