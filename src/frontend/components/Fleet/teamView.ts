import type { ComponentType } from 'react';

export interface TeamViewProps {
  teamId: string;
  /** The team's workspace, when it is not the one this page shows. */
  workspace?: string;
  open: boolean;
  onClose: () => void;
}

/**
 * The team view of a team in a chat on this machine (Members, Board, Messages, Graph), loaded when the person opens
 * it so the Fleet page stays light. Teams on other machines open in that machine's FLUJO instead.
 */
export async function loadTeamView(): Promise<ComponentType<TeamViewProps>> {
  return (await import('@/frontend/components/Ultrateam/UltrateamTeamView')).UltrateamTeamDialog;
}
