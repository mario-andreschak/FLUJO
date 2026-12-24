export type SaveProblem = 'busy' | 'full' | 'permission' | 'unavailable';

export type WaitingSaveKind = 'workflow' | 'goal' | 'team' | 'meeting' | 'automation' | 'answer';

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
}
