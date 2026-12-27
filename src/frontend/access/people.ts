import type { Person } from '@/shared/types/accounts';
import { whoIAm } from './accessWatch';

/** The name of somebody else. Nothing for the person at this page, and where nobody signs in with an own account. */
export function nameOfOther(person: Person | undefined): string | undefined {
  const me = whoIAm();
  return person && me !== undefined && person.id !== me ? person.name : undefined;
}
