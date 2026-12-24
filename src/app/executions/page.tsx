import { toAutomations, type OldAddressProps } from '../automation/oldAddress';

export default function ExecutionsPage(props: OldAddressProps) {
  return toAutomations(props);
}
