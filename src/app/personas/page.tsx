import { toAgents, type OldAddressProps } from '../oldAddress';

export default function PersonasPage(props: OldAddressProps) {
  return toAgents(props, { show: 'memory' });
}
