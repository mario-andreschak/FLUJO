import { toAgents, type OldAddressProps } from '../../flows/oldAddress';

export default function NewRolePage(props: OldAddressProps) {
  return toAgents(props, { new: 'template', template: 'new' });
}
