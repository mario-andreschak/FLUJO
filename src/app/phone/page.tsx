import { Box } from '@mui/material';
import PhonePage from '@/frontend/phone/PhonePage';

export default function Phone() {
  return (
    <Box sx={{ p: { xs: 2, md: 3, lg: 4 } }}>
      <PhonePage />
    </Box>
  );
}
