import type { PersonaRecoveryRestorePreview } from './personaRecovery';

export interface RestoreSelectionResult {
  /** Successfully written records or files, not merely attempted operations. */
  restored: number;
  /** Failed/skipped entries, plus markers for data omitted by a partial export. */
  failed: number;
}

/** What a person has to know about automations that came back. */
export interface AutomationsBack {
  /** These were on and are off now, so that they do not run on two computers. */
  switchedOff: number;
  /** The web address that starts them is a new one. */
  newAddress: number;
}

/** What came back and works only after a person did something, because a backup holds no keys. */
export type StillNeeded = {
  /** What it is called where people see it. */
  name: string;
} & (
  | { selection: 'models'; what: 'key' | 'address' | 'sign-in' }
  /** `start`: FLUJO does not know how the app starts. `files`: the program of the app is not on this computer. */
  | { selection: 'mcpServers'; what: 'files' | 'key' | 'address' | 'start' | 'sign-in' }
  | { selection: 'globalEnvVars'; what: 'key' }
);

export interface RestoreResponse {
  success: boolean;
  status?: 'complete' | 'partial' | 'failed' | 'empty';
  selectionResults?: Record<string, RestoreSelectionResult>;
  /** Something that is in the file did not come back. */
  retryHelps?: boolean;
  /** What stayed behind, and why. */
  leftOut?: LeftOut[];
  automations?: AutomationsBack;
  stillNeeded?: StillNeeded[];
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
 * - `start-value`: a shared value such an app starts with
 * - `link`: it only points to something else
 * - `name`: other computers cannot have a file with this name
 */
export type LeftOutReason = 'agent-memory' | 'unreadable' | 'incomplete' | 'missing' | 'host-access' | 'start-value' | 'link' | 'name';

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

const AT_WORK: ReadonlySet<BackupJob['state']> = new Set(['waiting', 'running', 'disk-full']);
/** It goes on by itself. */
export const isAtWork = ({ state }: Pick<BackupJob, 'state'>): boolean => AT_WORK.has(state);

export type BackupContentResult = 'completed' | 'empty' | 'failed';

/** What a person sees before a backup comes back. */
export interface BackupPreview {
  madeAt?: number;
  /** The workspace it was made in. Without a title nobody had named that one. */
  from?: { name: string; title?: string };
  /** It was made in another workspace than the one it goes into. */
  isOfAnother: boolean;
  /** `replaced`: so many of them are here too and become what they are in the file. */
  parts: Array<{ selection: string; inFile: number; replaced: number }>;
}

/** A backup that is being made, went into its file, or is being restored. It goes on after a restart. */
export interface BackupJob {
  id: string;
  kind: 'backup' | 'restore';
  /**
   * `waiting`: another one is at work. `disk-full`: it goes on by itself when there is room. `review`: a person has to
   * look at what comes back.
   */
  state: 'waiting' | 'running' | 'disk-full' | 'review' | 'finished' | 'failed';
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
  /** `review`: what is in the file. */
  preview?: BackupPreview;
  /** What a restore changed can be put back as it was until then. */
  undoUntil?: number;
  /** It is being put back as it was. */
  isUndoing?: boolean;
  /** It is as it was before, except for so much that somebody changed or went on with since. */
  undone?: { kept: number };
  /** Agents with memory come back into a workspace of this name, after a person looked at what is in the file. */
  agents?: { destination: string; preview?: PersonaRecoveryRestorePreview };
  /** `failed`: `newer` was made by a newer FLUJO, `invalid` is not a backup or damaged, `failed` is told in the log. */
  error?: 'newer' | 'invalid' | 'failed';
  /** Where the file lies on the computer FLUJO runs on, for people who may use its files. */
  path?: string;
}
