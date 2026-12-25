import { toAutomations, type OldAddressProps } from '../../oldAddress';

export default function WavesPage(props: OldAddressProps) {
  return toAutomations(props, 'day');
}
