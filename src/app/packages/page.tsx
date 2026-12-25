import { toAgents, type OldAddressProps } from '../flows/oldAddress';

export default function PackagesPage(props: OldAddressProps) {
  return toAgents(props, { new: 'package' });
}
