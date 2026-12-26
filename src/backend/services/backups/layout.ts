import { COPYABLE_SETTINGS } from '@/backend/services/fleet/copyRules';
import { StorageKey } from '@/shared/types/storage';

/**
 * What lies where in a backup. Everything version 1.0 had stays where it was, so older FLUJOs
 * read new backups; they do not look at the folders that came later.
 */
export const BACKUP_VERSION = '1.2';
export const BACKUP_INFO = 'backup-info.json';
export const CHATS = 'storage/conversations/';
/** Messages a chat shows and no longer gives to its AI, with their place among all it shows. */
export const SHOWN_MESSAGES = 'storage/shown-messages/';
/** For each chat its files, and `index.json` with what they are, written last. */
export const CHAT_FILES = 'storage/run-resources/';

/** Older backups had the programs of apps. */
export const APPS_FOLDER = 'mcp-servers/';

/** What is saved for each choice, a file for each entry. It comes back in this order: first what opens the rest. */
export const STORAGE_KEYS: Readonly<Record<string, readonly StorageKey[]>> = {
  encryptionKey: [StorageKey.ENCRYPTION_KEY],
  models: [StorageKey.MODELS],
  mcpServers: [StorageKey.MCP_SERVERS],
  flows: [StorageKey.FLOWS],
  automations: [StorageKey.PLANNED_EXECUTIONS],
  chatHistory: [StorageKey.CHAT_HISTORY],
  settings: [...COPYABLE_SETTINGS, StorageKey.SNAPSHOT_RETENTION_POLICY],
  globalEnvVars: [StorageKey.GLOBAL_ENV_VARS],
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const isDiskFull = (error: unknown): boolean =>
  ['ENOSPC', 'EDQUOT'].includes((error as NodeJS.ErrnoException | undefined)?.code ?? '');

/** The file is no backup, is damaged, or comes from a FLUJO that knows more than this one. */
export class BackupFileError extends Error {
  constructor(readonly reason: 'invalid' | 'newer', message: string) { super(message); }
}

/** What a restore may ask for. */
export const RESTORE_SELECTIONS: readonly string[] = [...Object.keys(STORAGE_KEYS), 'mcpServersFolder'];
