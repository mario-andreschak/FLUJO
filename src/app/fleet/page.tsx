import { Box } from '@mui/material';
import MachinesPage from '@/frontend/components/Fleet';
import { WIDE_PAGE } from '@/frontend/components/ui/pageMargins';

export default function FleetRoute() {
  return (
    <Box sx={WIDE_PAGE}>
      <MachinesPage />
    </Box>
  );
}
