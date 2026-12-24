export interface RestoreSelectionResult {
  /** Successfully written records or files, not merely attempted operations. */
  restored: number;
  /** Failed/skipped entries, plus markers for data omitted by a partial export. */
  failed: number;
}

export interface RestoreResponse {
  success: boolean;
  status?: 'complete' | 'partial' | 'failed' | 'empty';
  selectionResults?: Record<string, RestoreSelectionResult>;
  /** What stayed behind, and why. */
  leftOut?: LeftOut[];
  error?: string;
  /** `HOST_ACCESS_REQUIRED`: apps that run on the server computer were left out, because this person may not add or change them. */
  code?: string;
}

/**
 * Why something is not in a copy, or did not come back from one:
 * - `agent-memory`: a chat of an agent with memory, which has a backup of its own
 * - `unreadable`: its file could not be read, or not be written
 * - `incomplete`: it is there, without messages that are lost
 * - `missing`: the file is gone
 * - `host-access`: an app that runs on the server computer, which this person may not add or change
 */
export type LeftOutReason = 'agent-memory' | 'unreadable' | 'incomplete' | 'missing' | 'host-access';

export interface LeftOut {
  selection: string;
  /** What it is called where people see it. */
  name: string;
  /** The chat a file belongs to. */
  chat?: string;
  reason: LeftOutReason;
  /** `agent-memory`: how many chats, which are not named. */
  count?: number;
}

export type BackupContentResult = 'completed' | 'empty' | 'failed';

/** A backup that is being made, went into its file, or is being restored. It goes on after a restart. */
export interface BackupJob {
  id: string;
  kind: 'backup' | 'restore';
  /** `waiting`: another one is at work. `disk-full`: it goes on by itself when there is room. */
  state: 'waiting' | 'running' | 'disk-full' | 'finished' | 'failed';
  createdAt: number;
  selections: string[];
  fileName: string;
  bytesDone: number;
  bytesTotal: number;
  /** How large the file is, once it is finished. */
  size?: number;
  /** `disk-full`: how many bytes have to become free. */
  missingBytes?: number;
  leftOut: LeftOut[];
  backup?: { status: 'complete' | 'partial'; selectionResults: Record<string, BackupContentResult> };
  restore?: RestoreResponse;
  /** `failed`: `newer` was made by a newer FLUJO, `invalid` is not a backup or damaged, `failed` is told in the log. */
  error?: 'newer' | 'invalid' | 'failed';
  /** Where the file lies on the computer FLUJO runs on, for people who may use its files. */
  path?: string;
}
