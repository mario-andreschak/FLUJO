import type { ComponentType } from 'react';

export interface TeamViewProps {
  teamId: string;
}

/**
 * The team view of swarms across machines (#1889: Members, Board, Messages, Graph), when this FLUJO has it.
 * Returning null makes "Open team" open the team's chat instead. Point it at the exported component, e.g.
 * `return (await import('@/frontend/components/Ultrateam/UltrateamTeamView')).UltrateamTeamView;`.
 */
export async function loadTeamView(): Promise<ComponentType<TeamViewProps> | null> {
  return null;
}
