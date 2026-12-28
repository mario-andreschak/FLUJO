import Needs from '@/frontend/access/Needs';
import MachinesPage from '@/frontend/components/Fleet';

export default function FleetRoute() {
  return <Needs right="installation"><MachinesPage /></Needs>;
}
