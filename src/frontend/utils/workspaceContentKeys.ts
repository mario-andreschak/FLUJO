"use client";

import {
  DEFAULT_WORKSPACE,
  getSelectedWorkspace,
  workspaceLocalStorageKey,
  workspaceSessionKey,
} from './workspaceSelection';

export const FLOW_CLIPBOARD_STORAGE_KEY = 'flujo:flowClipboard';

export function flowClipboardStorageKey(): string {
  return workspaceLocalStorageKey(FLOW_CLIPBOARD_STORAGE_KEY);
}

const LEGACY_SESSION_KEYS = [
  'encryption_authenticated',
  'encryption_token',
  'encryption_key',
] as const;

export interface BrowserContentMigrationResult {
  copied: number;
  conflicts: number;
}

function migrateKey(
  storage: Storage,
  legacyKey: string,
  scopedKey: string,
  result: BrowserContentMigrationResult,
): void {
  try {
    const legacy = storage.getItem(legacyKey);
    if (legacy === null) return;
    const scoped = storage.getItem(scopedKey);
    if (scoped !== null) {
      if (scoped === legacy) {
        // A previous copy completed but removal was interrupted.
        storage.removeItem(legacyKey);
      } else {
        // Never guess which distinct value is newer. Preserve both for manual
        // recovery instead of silently discarding either side.
        result.conflicts += 1;
      }
      return;
    }
    storage.setItem(scopedKey, legacy);
    if (storage.getItem(scopedKey) === legacy) {
      storage.removeItem(legacyKey);
      result.copied += 1;
    }
  } catch {
    // Leave the legacy key intact when copy/verification fails so a later
    // bootstrap can retry without data loss.
  }
}

/**
 * One-time compatibility move for browser-held pre-workspace content. Legacy
 * values belong to default-workspace only and are never copied into a sibling.
 */
export function migrateLegacyBrowserWorkspaceContent(): BrowserContentMigrationResult {
  const result: BrowserContentMigrationResult = { copied: 0, conflicts: 0 };
  if (typeof window === 'undefined' || getSelectedWorkspace() !== DEFAULT_WORKSPACE) return result;

  migrateKey(window.localStorage, FLOW_CLIPBOARD_STORAGE_KEY, flowClipboardStorageKey(), result);
  for (const key of LEGACY_SESSION_KEYS) {
    migrateKey(window.sessionStorage, key, workspaceSessionKey(key), result);
  }

  return result;
}
