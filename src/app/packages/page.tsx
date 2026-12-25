import { toAgents, type OldAddressProps } from '../oldAddress';

export default function PackagesPage(props: OldAddressProps) {
  return toAgents(props, { new: 'package' });
}
