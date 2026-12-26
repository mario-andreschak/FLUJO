import { Box } from '@mui/material';
import UsagePage from '@/frontend/components/usage/UsagePage';
import { WIDE_PAGE } from '@/frontend/components/ui/pageMargins';
import { ForOneself } from '@/frontend/access/LookOnly';

export default function Usage() {
  return (
    <Box sx={WIDE_PAGE}>
      <ForOneself>
        <UsagePage />
      </ForOneself>
    </Box>
  );
}
