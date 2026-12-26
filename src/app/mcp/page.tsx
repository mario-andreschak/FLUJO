import { Box } from '@mui/material';
import AppsPage from '@/frontend/components/mcp/page/AppsPage';
import { WIDE_PAGE } from '@/frontend/components/ui/pageMargins';

export const dynamic = 'force-dynamic';

export default function McpPage() {
  return (
    <Box data-tour="mcp-overview" sx={WIDE_PAGE}>
      <AppsPage />
    </Box>
  );
}
