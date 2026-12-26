import type { MemoryItem } from '@/shared/types/enduringAgent';

/** Somebody stands for this note: the person or the app it is from, or the person who kept what the agent concluded. */
export const isConfirmedNote = ({ trust, reviewedAt }: Pick<MemoryItem, 'trust' | 'reviewedAt'>): boolean => (
  trust === 'explicit_user' || trust === 'verified_tool' || (trust === 'model_inference' && reviewedAt !== undefined)
);
