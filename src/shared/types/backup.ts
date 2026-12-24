import type { PersonaRecoveryRestorePreview } from './personaRecovery';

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
 * - `link`: it only points to something else
 * - `database`: a database, which cannot be copied as a file while a program may write to it
 * - `name`: other computers cannot have a file with this name
 */
export type LeftOutReason = 'agent-memory' | 'unreadable' | 'incomplete' | 'missing' | 'host-access' | 'link' | 'database' | 'name';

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

/** The selection of a backup with the agents with memory and all that belongs to them. It stands alone. */
export const AGENTS_SELECTION = 'agents';
export const isOfAgents = ({ selections }: Pick<BackupJob, 'selections'>): boolean => selections.includes(AGENTS_SELECTION);

const AT_WORK: ReadonlySet<BackupJob['state']> = new Set(['waiting', 'running', 'disk-full', 'agents-at-work']);
/** It goes on by itself. */
export const isAtWork = ({ state }: Pick<BackupJob, 'state'>): boolean => AT_WORK.has(state);

export type BackupContentResult = 'completed' | 'empty' | 'failed';

/** A backup that is being made, went into its file, or is being restored. It goes on after a restart. */
export interface BackupJob {
  id: string;
  kind: 'backup' | 'restore';
  /**
   * `waiting`: another one is at work. `disk-full`: it goes on by itself when there is room. `agents-at-work`: it goes on
   * by itself when they have finished. `review`: a person has to look at what comes back.
   */
  state: 'waiting' | 'running' | 'disk-full' | 'agents-at-work' | 'review' | 'finished' | 'failed';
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
  /** Agents with memory come back in a new workspace, after a person looked at what is in the file. */
  agents?: { destination: string; preview?: PersonaRecoveryRestorePreview };
  /**
   * `failed`: `newer` was made by a newer FLUJO, `invalid` is not a backup or damaged, `destination` is the name of a
   * workspace that is there already, `failed` is told in the log.
   */
  error?: 'newer' | 'invalid' | 'destination' | 'failed';
  /** Where the file lies on the computer FLUJO runs on, for people who may use its files. */
  path?: string;
}
