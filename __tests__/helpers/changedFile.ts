import type { FileChange, FileChanges } from '@/shared/types/earlierFiles';

/** What the server says about the files of a chat. */
export const changesOf = (files: FileChange[], facts: Partial<FileChanges> = {}): FileChanges =>
  ({ files, asBefore: [], isElsewhere: false, goesOn: false, isForgotten: false, ...facts });

/** A file an AI changed in /work, as the server lists it. */
export const changedFile = (name: string, facts: Partial<FileChange> = {}): FileChange => ({
  path: `/work/${name}`, shown: name, kind: 'changed', size: 10, at: 1,
  canComeBack: true, isChangedSince: false, isUnsure: false, isThere: true, ...facts,
});
