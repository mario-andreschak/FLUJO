/** What waits for one person, whatever they look at. */
export interface PeopleNews {
  invitations: { teamId: string; team: string; from?: string }[];
  /** Workspaces of theirs that somebody else deleted. */
  deletedWorkspaces: { name: string; title?: string; by: string; keptUntil: number }[];
}
