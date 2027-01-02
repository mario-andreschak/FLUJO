import AllAgents from '@/frontend/components/AgentWithMemory/all/AllAgents';
import { toAgents, type OldAddressProps } from '../oldAddress';

/** What the page Agents opens has stood behind this address as well. */
const OPENS_ON_AGENTS = ['create', 'new', 'template', 'unfinished', 'flow'];

export default async function PersonasPage(props: OldAddressProps) {
  const asked = await props.searchParams;
  return OPENS_ON_AGENTS.some((name) => name in asked) ? toAgents(props, { show: 'memory' }) : <AllAgents />;
}
