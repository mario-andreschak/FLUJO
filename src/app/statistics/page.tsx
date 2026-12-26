import { Box } from '@mui/material';
import UsagePage from '@/frontend/components/usage/UsagePage';
import { WIDE_PAGE } from '@/frontend/components/ui/pageMargins';

export default function Usage() {
  return (
    <Box sx={WIDE_PAGE}>
      <UsagePage />
    </Box>
  );
}
