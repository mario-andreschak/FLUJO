import { toAutomations, type OldAddressProps } from '../automation/oldAddress';

export default function WavesPage(props: OldAddressProps) {
  return toAutomations(props, 'day');
}
