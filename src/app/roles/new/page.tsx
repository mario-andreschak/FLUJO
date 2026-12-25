import { toAgents, type OldAddressProps } from '../../oldAddress';

export default function NewRolePage(props: OldAddressProps) {
  return toAgents(props, { new: 'template', template: 'new' });
}
