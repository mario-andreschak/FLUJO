import type { FileChange } from '@/shared/types/earlierFiles';

/** A file an AI changed in /work, as the server lists it. */
export const changedFile = (name: string, facts: Partial<FileChange> = {}): FileChange => ({
  path: `/work/${name}`, shown: name, kind: 'changed', size: 10, at: 1,
  canComeBack: true, isChangedSince: false, isUnsure: false, isThere: true, ...facts,
});
