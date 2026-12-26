import { Box } from '@mui/material';
import PhonePage from '@/frontend/phone/PhonePage';
import { WIDE_PAGE } from '@/frontend/components/ui/pageMargins';

export default function Phone() {
  return (
    <Box sx={WIDE_PAGE}>
      <PhonePage />
    </Box>
  );
}
