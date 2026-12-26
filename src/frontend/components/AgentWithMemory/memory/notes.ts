import type { TranslationKey } from '@/frontend/i18n/messages';
import { dayInputValue } from '@/frontend/utils/dayInput';
import type { MemoryItem } from '@/shared/types/enduringAgent';

const DAY_MS = 86_400_000;

export function noteSource(note: MemoryItem): TranslationKey {
  if (note.trust === 'explicit_user' || note.sourceRefs.some(({ kind }) => kind === 'user_statement')) return 'agentPage.memory.fromYou';
  if (note.trust === 'verified_tool') return 'agentPage.memory.fromApp';
  return note.trust === 'model_inference' ? 'agentPage.memory.fromAgent' : 'agentPage.memory.fromOutside';
}

/** Whole days until nobody has confirmed the note in time; 0 on the last day, undefined when it does not run out. */
export function daysLeft({ status, expiresAt }: MemoryItem, now: number): number | undefined {
  if (status !== 'candidate' || expiresAt === undefined) return undefined;
  return Math.max(0, Math.floor((expiresAt - now) / DAY_MS));
}

export const mayBeImportant = ({ status, trust }: MemoryItem) => (
  status === 'active' && (trust === 'explicit_user' || trust === 'verified_tool')
);

/** The start or the end of a chosen day; the exact time stays when the day was not changed. */
export function dayTime(value: string, edge: 'start' | 'end', before?: number): number | undefined {
  if (!value) return undefined;
  if (before !== undefined && value === dayInputValue(before)) return before;
  return new Date(`${value}T${edge === 'start' ? '00:00:00.000' : '23:59:59.999'}`).getTime();
}
