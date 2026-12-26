import { Box } from '@mui/material';
import AutomationsPage from '@/frontend/components/automations/AutomationsPage';
import { WIDE_PAGE } from '@/frontend/components/ui/pageMargins';
import { leadTo, type OldAddressProps } from '../../oldAddress';

export const dynamic = 'force-dynamic';

export default async function Page({ searchParams }: OldAddressProps) {
  const { view, ...others } = await searchParams;
  if (view === 'teams') leadTo('/fleet', others);
  return (
    <Box sx={WIDE_PAGE}>
      <AutomationsPage />
    </Box>
  );
}
