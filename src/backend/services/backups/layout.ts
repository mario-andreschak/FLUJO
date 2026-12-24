import { StorageKey } from '@/shared/types/storage';

/**
 * What lies where in a backup. Everything version 1.0 had stays where it was, so older FLUJOs
 * read new backups; they do not look at the folders that came later.
 */
export const BACKUP_VERSION = '1.1';
export const BACKUP_INFO = 'backup-info.json';
export const CHATS = 'storage/conversations/';
/** Messages a chat shows and no longer gives to its AI, with their place among all it shows. */
export const SHOWN_MESSAGES = 'storage/shown-messages/';
/** For each chat its files, and `index.json` with what they are, written last. */
export const CHAT_FILES = 'storage/run-resources/';

/** Older backups had the programs of apps. */
export const APPS_FOLDER = 'mcp-servers/';

export const STORAGE_KEYS: Readonly<Record<string, StorageKey>> = {
  models: StorageKey.MODELS,
  mcpServers: StorageKey.MCP_SERVERS,
  flows: StorageKey.FLOWS,
  chatHistory: StorageKey.CHAT_HISTORY,
  settings: StorageKey.THEME,
  globalEnvVars: StorageKey.GLOBAL_ENV_VARS,
  encryptionKey: StorageKey.ENCRYPTION_KEY,
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A chat of an agent with memory. It belongs to that agent's own backup. */
export function isAgentMemoryChat(value: unknown): boolean {
  return isRecord(value) && (
    ['personaAttribution', 'personaTargetId', 'personaInstructionContext'].some(field => Object.hasOwn(value, field))
    || value.personaArchived === true
    || value.personaOwned === true
  );
}

export const isDiskFull = (error: unknown): boolean =>
  ['ENOSPC', 'EDQUOT'].includes((error as NodeJS.ErrnoException | undefined)?.code ?? '');

/** The file is no backup, is damaged, or comes from a FLUJO that knows more than this one. */
export class BackupFileError extends Error {
  constructor(readonly reason: 'invalid' | 'newer', message: string) { super(message); }
}

/** What a restore may ask for. */
export const RESTORE_SELECTIONS: readonly string[] = [...Object.keys(STORAGE_KEYS), 'mcpServersFolder'];
