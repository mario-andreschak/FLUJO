import { request } from '@/frontend/utils/request';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { AgentGroup, PersonaOverview } from '@/shared/types/enduringAgent';

export interface OverviewQuery {
  group?: AgentGroup;
  /** Words of the name, of what it is for, or of its folder. */
  search: string;
  /** How many of them. */
  show: number;
}

/** All agents with memory at one look. */
export function readPersonaOverview({ group, search, show }: OverviewQuery): Promise<PersonaOverview> {
  const query = new URLSearchParams({ show: String(show), ...(search ? { query: search } : {}), ...(group ? { group } : {}) });
  return request(withWorkspaceUrl(`/v1/personas/overview?${query}`));
}
