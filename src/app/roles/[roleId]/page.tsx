import { toAgents, type OldAddressProps } from '../../oldAddress';

export default async function RolePage({ params, ...props }: OldAddressProps & { params: Promise<{ roleId: string }> }) {
  return toAgents(props, { new: 'template', template: (await params).roleId });
}
