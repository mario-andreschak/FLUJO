/** How a file was before an AI changed it, and the way back (docs/architecture/earlier-files.md). */
export type FileChangeKind = 'new' | 'changed' | 'moved' | 'deleted';

/** What a call is about to do with a file. What is only moved comes back by getting its earlier name again. */
export type FileFate = 'changed' | 'deleted' | 'moved';

/** A file a step of the talk changed. */
export interface ChangedFileInTalk {
  /** As a person reads it: from the folder of the chat on, whole when it lies somewhere else. */
  path: string;
  /** The whole path. FLUJO 3.51 and older did not note this and `call`. */
  file?: string;
  /** `A`: new, `M`: changed, `R`: moved, `D`: deleted. */
  status: string;
  from?: string;
  /** The change it belongs to, to take exactly that back. */
  call?: number;
  /** The person took it back, with this change. */
  back?: number;
  /** It stayed as it is when the person took back everything with this change. */
  leftBy?: number;
  /** So many files the same call changed are not named. `back`: they were taken back too, with this change, but for so many as are `left`. */
  others?: { count: number; back?: number; left?: number };
}

/** What the steps of one turn made of a file together. */
export interface TurnFile extends Omit<ChangedFileInTalk, 'call'> {
  calls?: number[];
}

export interface FileChange {
  /** The whole path on the computer FLUJO runs on. */
  path: string;
  /** The path as a person reads it: from the chat's folder on. */
  shown: string;
  kind: FileChangeKind;
  /** Where a moved file was. */
  from?: string;
  size: number;
  at: number;
  /** Lines that came and went, for a text. */
  added?: number;
  removed?: number;
  /** FLUJO keeps how it was before. */
  canComeBack: boolean;
  /** Somebody changed it after the AI did. */
  isChangedSince: boolean;
  /** It changed while a program of the chat went on: by that program, or by the person. */
  isUnsure: boolean;
  /** Something lies at this path now. */
  isThere: boolean;
  /** It lies outside the project, and the person who asks may not use the whole computer. */
  isOutOfReach?: true;
}

/** A file that was changed and differs no more. */
export interface FileAsBefore extends Pick<FileChange, 'path' | 'shown' | 'at'> {
  /** The person took it back, with this change. */
  back?: number;
}

export interface FileChanges {
  files: FileChange[];
  asBefore: FileAsBefore[];
  /** A command or an app ran that can also have changed files FLUJO does not see. */
  isElsewhere: boolean;
  /** A program one of the calls started is still at work. */
  goesOn: boolean;
  /** The talk names changed files, but nothing about them is kept with this chat. */
  isForgotten: boolean;
}

export interface ChangedLine {
  kind: 'added' | 'removed' | 'same' | 'gap';
  text: string;
  /** Where the line stands in the file: as it was for a removed line, as it is now for the others. */
  number?: number;
}

/** What one step of the work made of a file. */
export interface FileStep {
  id: number;
  at: number;
  kind: FileChangeKind;
  from?: string;
  /** The step of the agent that did it, when several of its steps speak in the chat. */
  node?: string;
  /** The person went back here. */
  isBack: boolean;
  added: number;
  removed: number;
  lines: ChangedLine[];
  /** Why there are no lines: it is no text, it is very long, or FLUJO does not keep it any more. */
  noLines?: 'binary' | 'large' | 'missing';
}

/**
 * `beside`: the person had changed the file since, so the earlier one lies next to it. `stays`: the person's version
 * is what is there. `notKept`: FLUJO does not keep the earlier one any more. `held`: another program has it open.
 * `noRoom`: the disk has no room for it, or for keeping what is there now. `outOfReach`: the person may not use the whole computer.
 * `unsure`: the person may have changed it themselves and did not name it, so it is what it was.
 */
export type BroughtBack = 'back' | 'beside' | 'stays' | 'notKept' | 'held' | 'noRoom' | 'outOfReach' | 'unsure';

export interface BroughtBackFile {
  path: string;
  shown: string;
  outcome: BroughtBack;
  /** The name of the earlier one that lies next to it. */
  beside?: string;
}

/** `id`: with it, bringing back can be taken back too. */
export interface BroughtBackFiles {
  id: number;
  files: BroughtBackFile[];
}

export interface EarlierFilesStatus {
  count: number;
  size: number;
  most: number;
  oldest?: number;
  /** The disk has no room for another one. */
  isFull: boolean;
  canOpenFolder: boolean;
}

/** What somebody set before FLUJO decided by itself how much is kept. */
export interface SavedFileLimits {
  isTidied: boolean;
  most: number;
  days?: number;
}
