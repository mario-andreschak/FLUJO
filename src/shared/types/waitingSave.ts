export type SaveProblem = 'busy' | 'full' | 'permission' | 'unavailable';

export type WaitingSaveKind = 'workflow' | 'goal' | 'team' | 'meeting' | 'automation' | 'answer' | 'chat';

/** Something FLUJO holds in memory because the storage refuses it; it is tried again until it is stored. */
export interface WaitingSave {
  kind: WaitingSaveKind;
  id: string;
  problem: SaveProblem;
}

export interface StorageStatus {
  waiting: WaitingSave[];
  /** The timing diagnostics the owner switched on cannot be written. */
  traceNotWritten: boolean;
  /** New work has been waiting for some time because FLUJO has too little free memory. */
  workWaitsForMemory: boolean;
  /** People signed in here before, but nothing says any more whether they still should. */
  didPeopleSignInBefore: boolean;
}
