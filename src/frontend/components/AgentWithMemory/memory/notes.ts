import type { TranslationKey } from '@/frontend/i18n/messages';
import { dayInputValue } from '@/frontend/utils/dayInput';
import type { MemoryItem } from '@/shared/types/enduringAgent';
import { isConfirmedNote } from '@/shared/utils/confirmedNote';

const DAY_MS = 86_400_000;

/** A person's own words are theirs, and so is what they confirmed. What an agent made of them is not. */
export function noteSource({ trust, reviewedAt }: Pick<MemoryItem, 'trust' | 'reviewedAt'>): TranslationKey {
  if (trust === 'verified_tool') return 'agentPage.memory.fromApp';
  if (isConfirmedNote({ trust, reviewedAt })) return 'agentPage.memory.fromYou';
  return trust === 'model_inference' ? 'agentPage.memory.fromAgent' : 'agentPage.memory.fromOutside';
}

/** Whole days until nobody has confirmed the note in time; 0 on the last day, undefined when it does not run out. */
export function daysLeft({ status, expiresAt }: MemoryItem, now: number): number | undefined {
  if (status !== 'candidate' || expiresAt === undefined) return undefined;
  return Math.max(0, Math.floor((expiresAt - now) / DAY_MS));
}

/** What the agent concluded too: with this the person stands for it. */
export const mayBeImportant = ({ status, trust }: MemoryItem) => status === 'active' && trust !== 'external_untrusted';

/** The start or the end of a chosen day; the exact time stays when the day was not changed. */
export function dayTime(value: string, edge: 'start' | 'end', before?: number): number | undefined {
  if (!value) return undefined;
  if (before !== undefined && value === dayInputValue(before)) return before;
  return new Date(`${value}T${edge === 'start' ? '00:00:00.000' : '23:59:59.999'}`).getTime();
}
