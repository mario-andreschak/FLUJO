import type { PeopleListProblem } from '@/shared/types/accounts';
import type { InstallMode } from '@/utils/paths';

/** What FLUJO answers everywhere while its list of people is not there. */
export interface PeopleListGone {
  problem: PeopleListProblem;
  installMode: InstallMode;
  /** Only for a browser on the computer FLUJO runs on. */
  listBelongsAt?: string;
}

export function peopleListGone(status: number, answer: unknown): PeopleListGone | undefined {
  const { code, problem, installMode, listBelongsAt } = (answer ?? {}) as Partial<PeopleListGone> & { code?: unknown };
  return status === 503 && code === 'ACCOUNTS_DAMAGED' && problem && installMode ? { problem, installMode, listBelongsAt } : undefined;
}

export const peopleListGoneIn = async (response: Response): Promise<PeopleListGone | undefined> =>
  peopleListGone(response.status, await response.json().catch(() => undefined));
