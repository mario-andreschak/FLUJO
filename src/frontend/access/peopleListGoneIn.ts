import type { PeopleListProblem } from '@/shared/types/accounts';
import type { InstallMode } from '@/utils/paths';

/** What FLUJO answers everywhere while its list of people is not there. */
export interface PeopleListGone {
  problem: PeopleListProblem;
  installMode: InstallMode;
  /** Only for a browser on the computer FLUJO runs on. */
  listBelongsAt?: string;
}

export async function peopleListGoneIn(response: Pick<Response, 'status' | 'json'>): Promise<PeopleListGone | undefined> {
  if (response.status !== 503) return undefined;
  const answer = await response.json().catch(() => undefined) as PeopleListGone & { code?: unknown } | undefined;
  if (answer?.code !== 'ACCOUNTS_DAMAGED') return undefined;
  const { problem, installMode, listBelongsAt } = answer;
  return { problem, installMode, listBelongsAt };
}
