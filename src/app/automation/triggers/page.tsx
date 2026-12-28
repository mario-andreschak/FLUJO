import AutomationsPage from '@/frontend/components/automations/AutomationsPage';
import { leadTo, type OldAddressProps } from '../../oldAddress';

export const dynamic = 'force-dynamic';

export default async function Page({ searchParams }: OldAddressProps) {
  const { view, ...others } = await searchParams;
  if (view === 'teams') leadTo('/fleet', others);
  return <AutomationsPage />;
}
