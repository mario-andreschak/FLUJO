import AgentWithMemory from '@/frontend/components/AgentWithMemory';

export default async function AgentWithMemoryPage({
  params,
}: {
  params: Promise<{ personaId: string }>;
}) {
  const { personaId } = await params;
  return <AgentWithMemory key={personaId} agentId={personaId} />;
}
