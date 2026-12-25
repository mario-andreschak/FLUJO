import { toAgents, type OldAddressProps } from '../flows/oldAddress';

export default function PersonasPage(props: OldAddressProps) {
  return toAgents(props, { show: 'memory' });
}
