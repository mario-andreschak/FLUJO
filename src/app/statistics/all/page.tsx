import { Box } from '@mui/material';
import AllNumbersPage from '@/frontend/components/usage/all/AllNumbersPage';
import { WIDE_PAGE } from '@/frontend/components/ui/pageMargins';

export default function AllNumbers() {
  return (
    <Box sx={WIDE_PAGE}>
      <AllNumbersPage />
    </Box>
  );
}
