export type SaveProblem = 'busy' | 'full' | 'permission' | 'unavailable';

export type WaitingSaveKind = 'workflow' | 'goal' | 'team' | 'meeting' | 'automation' | 'answer' | 'chat';

/** Something FLUJO holds in memory because the storage refuses it; it is tried again until it is stored. */
export interface WaitingSave {
  kind: WaitingSaveKind;
  id: string;
  problem: SaveProblem;
}

/** `installation`: what belongs to this FLUJO itself, beside the workspaces. */
export type LostWithContainer = 'everything' | 'installation';

export interface StorageStatus {
  waiting: WaitingSave[];
  /** The timing diagnostics the owner switched on cannot be written. */
  traceNotWritten: boolean;
  /** New work has been waiting for some time because FLUJO has too little free memory. */
  workWaitsForMemory: boolean;
  /** What the next update of the container takes away. */
  lostWithContainer?: LostWithContainer;
  /** FLUJO runs in Docker and cannot see that this page is open on the same computer. */
  isComputerUnknown?: boolean;
  /** People signed in here before, but nothing says any more whether they still should. */
  didPeopleSignInBefore: boolean;
}
