import { toAgents, type OldAddressProps } from '../oldAddress';

export default function RolesPage(props: OldAddressProps) {
  return toAgents(props, { new: 'template' });
}
