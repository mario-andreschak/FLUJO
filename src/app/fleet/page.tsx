import { Suspense } from 'react';
import { Box } from '@mui/material';
import Needs from '@/frontend/access/Needs';
import MachinesPage from '@/frontend/components/Fleet';

export default function FleetRoute() {
  return (
    <Box sx={{ p: { xs: 2, md: 3, lg: 4 } }}>
      <Suspense fallback={null}><Needs right="installation"><MachinesPage /></Needs></Suspense>
    </Box>
  );
}
