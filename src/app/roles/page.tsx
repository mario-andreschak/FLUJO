import { toAgents, type OldAddressProps } from '../flows/oldAddress';

export default function RolesPage(props: OldAddressProps) {
  return toAgents(props, { new: 'template' });
}
