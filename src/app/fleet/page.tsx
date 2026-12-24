import { Suspense } from 'react';
import MachinesPage from '@/frontend/components/Fleet';

export default function FleetRoute() {
  return <Suspense fallback={null}><MachinesPage /></Suspense>;
}
