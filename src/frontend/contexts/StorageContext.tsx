"use client";

import React, { createContext, useContext, useCallback, useState, useEffect, useRef } from 'react';
import { saveSettingsChange, StorageKey } from '@/utils/storage';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { mayWorkLater } from '@/frontend/services/personas/unsavedValues';
import { changeSharedValues, ValuesChanged } from '@/frontend/services/sharedValues';
import { request } from '@/frontend/utils/request';
import { createLogger } from '@/utils/logger';
import type { ChangeTopic } from '@/shared/types/changes';
import type { ShownValue, ShownValues, ValuesChangedMeanwhile } from '@/shared/types/storage/globalValues';
import { mayNow } from '@/frontend/access/rights';
import { Settings } from '@/shared/types/storage/storage';
import { createDefaultSettings } from '@/shared/config/defaultSettings';
import {
  ENCRYPTION_UNLOCKED_EVENT,
  encryptionSessionStorageKey,
} from '@/frontend/utils/encryptionLock';
import { getSelectedWorkspace, onWorkspaceChanged } from '@/frontend/utils/workspaceSelection';

// Create a logger instance for this file
const log = createLogger('frontend/contexts/StorageContext');

export interface GlobalEnvChanges {
  removed?: string[];
  /** A new name with the one it was stored under, so a masked secret keeps its stored value; the old name stays. */
  renames?: Record<string, string>;
  /** The values as the person saw them, so nothing others changed since is overwritten unasked. */
  seen: ValuesChangedMeanwhile['current'];
}

interface StorageContextType {
  setKey: (key: string) => Promise<void>;
  changeKey: (oldKey: string, newKey: string) => Promise<boolean>;
  verifyKey: (key: string) => Promise<boolean>;
  globalEnvVars: ShownValues;
  /** Saves `vars`, which holds only what the person changed, and removes `changes.removed`, all in one write. */
  setGlobalEnvVars: (vars: Record<string, ShownValue>, changes: GlobalEnvChanges) => Promise<void>;
  isLoading: boolean; // Loading state
  settings: Settings; // Application settings
  /**
   * True only once settings were genuinely read from persistent storage. While
   * USER encryption is locked the settings route returns 423 and we fall back
   * to defaults; in that case this stays false so consumers (e.g. the guided
   * tour) don't act on fallback data. It flips to true after a successful
   * (post-unlock) read.
   */
  settingsHydrated: boolean;
  /** Runs `change` on the settings saved by then and saves the result. Fails when it could not be saved. */
  updateSettings: (change: (current: Settings) => Settings) => Promise<void>;
}

const KEYS: readonly ChangeTopic[] = ['keys'];
const VALUES: readonly ChangeTopic[] = ['values', 'keys'];
const WORKSPACE_LEFT = 'Another workspace was opened meanwhile';

/** FLUJO starts by itself. Nothing on the page waits for its apps and automations. */
async function makeSureFlujoStarts(): Promise<void> {
  try {
    const response = await fetch('/api/init');
    if (!response.ok) log.warn('Storage initialization warning:', (await response.json() as { error?: string }).error);
  } catch (error) {
    log.warn('Storage initialization could not be asked for:', error);
  }
}

const StorageContext = createContext<StorageContextType>({
  setKey: async () => {},
  changeKey: async () => false,
  verifyKey: async () => false,
  globalEnvVars: {},
  setGlobalEnvVars: async () => {},
  isLoading: true,
  settings: createDefaultSettings(),
  settingsHydrated: false,
  updateSettings: async () => {},
});

export const useStorage = () => useContext(StorageContext);

export const StorageProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [answered, setAnswered] = useState({ values: false, settings: false });
  /** Counts up when everything has to be read anew: another workspace is open, or this one was unlocked. */
  const [opened, setOpened] = useState(0);
  // Track whether settings were genuinely read from storage (vs. the locked
  // 423 fallback to defaults). See StorageContextType.settingsHydrated.
  const [settingsHydrated, setSettingsHydrated] = useState(false);
  const [globalEnvVars, setGlobalEnvVarsState] = useState<ShownValues>({});
  const [settings, setSettings] = useState<Settings>(createDefaultSettings);

  // Define encryption-related functions first
  const setKey = useCallback(async (key: string) => {
    log.debug('setKey: Entering method');
    try {
      const response = await fetch('/api/encryption/secure', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          action: 'initialize',
          password: key
        }),
      });

      if (!response.ok) {
        throw new Error('Failed to set encryption key');
      }
    } catch (error) {
      log.warn('setKey: Failed to set encryption key:', error);
      throw new Error('Private encryption setup failed');
    }
  }, []);

  const changeKey = useCallback(async (oldKey: string, newKey: string): Promise<boolean> => {
    log.debug('changeKey: Entering method');
    try {
      const response = await fetch('/api/encryption/secure', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          action: 'change_password',
          oldPassword: oldKey,
          newPassword: newKey
        }),
      });

      if (!response.ok) {
        throw new Error('Failed to change encryption key');
      }

      const data = await response.json();
      
      // If successful and we have a session token, update it
      if (data.success && typeof window !== 'undefined') {
        // Get the current token
        const currentToken = sessionStorage.getItem(encryptionSessionStorageKey('encryption_token'));
        if (currentToken) {
          // Authenticate with the new password to get a new token
          const authResponse = await fetch('/api/encryption/secure', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              action: 'authenticate',
              password: newKey
            }),
          });
          
          if (authResponse.ok) {
            const authData = await authResponse.json();
            if (authData.success && authData.token) {
              // Update the session token
              sessionStorage.setItem(encryptionSessionStorageKey('encryption_token'), authData.token);
              sessionStorage.setItem(encryptionSessionStorageKey('encryption_authenticated'), 'true');
              // Remove the old password if it exists
              sessionStorage.removeItem(encryptionSessionStorageKey('encryption_key'));
            }
          }
        }
      }
      
      return data.success === true;
    } catch (error) {
      log.warn('changeKey: Failed to change encryption key:', error);
      return false;
    }
  }, []);

  const verifyKey = useCallback(async (key: string): Promise<boolean> => {
    log.debug('verifyKey: Entering method');
    try {
      const response = await fetch('/api/encryption/secure', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          action: 'verify_password',
          password: key
        }),
      });

      if (!response.ok) {
        throw new Error('Failed to verify encryption key');
      }

      const data = await response.json();
      
      // If the password is valid and we have a token, store it in session storage
      if (data.valid && data.token && typeof window !== 'undefined') {
        sessionStorage.setItem(encryptionSessionStorageKey('encryption_token'), data.token);
        sessionStorage.setItem(encryptionSessionStorageKey('encryption_authenticated'), 'true');
        // Remove the old password if it exists
        sessionStorage.removeItem(encryptionSessionStorageKey('encryption_key'));
      }
      
      return data.valid === true;
    } catch (error) {
      log.warn('verifyKey: Failed to verify encryption key:', error);
      return false;
    }
  }, []);

  const loadSettings = useCallback(async (): Promise<Settings> => {
    const workspace = getSelectedWorkspace();
    const defaultSettings = createDefaultSettings();
    const { value } = await request<{ value: Settings | null }>(
      `/api/storage?key=${encodeURIComponent(StorageKey.SPEECH_SETTINGS)}&defaultValue=${encodeURIComponent(JSON.stringify(null))}`,
    );
    if (getSelectedWorkspace() !== workspace) throw new Error(WORKSPACE_LEFT);
    // Persist fresh-install defaults so backend-only feature checks see the
    // same values as the settings UI. Settings saved by now stay as they are.
    const loaded = value ?? (mayNow('edit') ? await saveSettingsChange(defaultSettings, defaultSettings) : defaultSettings);
    if (getSelectedWorkspace() !== workspace) throw new Error(WORKSPACE_LEFT);
    log.debug('Loaded settings from storage', { settings: loaded });
    setSettings(loaded);
    setSettingsHydrated(true);
    return loaded;
  }, []);

  const loadGlobalEnvVars = useCallback(async () => {
    const workspace = getSelectedWorkspace();
    const { variables = {} } = await request<{ variables?: ShownValues }>('/api/env?includeSecrets=false');
    if (getSelectedWorkspace() !== workspace) throw new Error(WORKSPACE_LEFT);
    setGlobalEnvVarsState(variables);
  }, []);

  /** Reads one part, and says whether that is done: there is an answer, or FLUJO said no. */
  const read = async (part: keyof typeof answered, load: () => Promise<unknown>): Promise<boolean> => {
    try {
      await load();
      return true;
    } catch (error) {
      log.warn(`Could not read the saved ${part}:`, error);
      return !mayWorkLater(error);
    } finally {
      setAnswered((now) => (now[part] ? now : { ...now, [part]: true }));
    }
  };
  useUpToDate(KEYS, () => read('settings', loadSettings), { of: opened });
  useUpToDate(VALUES, () => read('values', loadGlobalEnvVars), { of: opened });

  useEffect(() => {
    const readAnew = () => setOpened((times) => times + 1);
    const unsubscribeWorkspace = onWorkspaceChanged(() => {
      setGlobalEnvVarsState({});
      setSettings(createDefaultSettings());
      setSettingsHydrated(false);
      readAnew();
    });
    window.addEventListener(ENCRYPTION_UNLOCKED_EVENT, readAnew);
    return () => {
      unsubscribeWorkspace();
      window.removeEventListener(ENCRYPTION_UNLOCKED_EVENT, readAnew);
    };
  }, []);

  useEffect(() => { void makeSureFlujoStarts(); }, []);

  const setGlobalEnvVars = useCallback(async (
    vars: Record<string, ShownValue>,
    { removed = [], renames = {}, seen }: GlobalEnvChanges,
  ) => {
    log.debug('setGlobalEnvVars: Entering method');
    try {
      // Use the server-side API to securely store environment variables
      setGlobalEnvVarsState(await changeSharedValues({
        action: 'setAll',
        variables: vars,
        remove: removed,
        renames,
        seen: Object.fromEntries([...Object.keys(vars), ...removed].map((name) => [name, seen[name]?.revision ?? null])),
      }));
    } catch (error) {
      if (!(error instanceof ValuesChanged)) log.error('setGlobalEnvVars: Error setting environment variables:', error);
      throw error;
    }
  }, []);

  const earlierSaves = useRef<Promise<unknown>>(Promise.resolve());
  const updateSettings = useCallback((change: (current: Settings) => Settings) => {
    const workspace = getSelectedWorkspace();
    const save = earlierSaves.current.then(async () => {
      if (getSelectedWorkspace() !== workspace) throw new Error(WORKSPACE_LEFT);
      const saved = await loadSettings();
      const changed = change(saved);
      if (changed !== saved) {
        const written = await saveSettingsChange(saved, changed);
        if (getSelectedWorkspace() === workspace) setSettings(written);
      }
    });
    earlierSaves.current = save.catch(() => undefined);
    return save;
  }, [loadSettings]);

  return (
    <StorageContext.Provider
      value={{
        setKey,
        changeKey,
        verifyKey,
        globalEnvVars,
        setGlobalEnvVars,
        isLoading: !(answered.values && answered.settings),
        settings,
        settingsHydrated,
        updateSettings,
      }}
    >
      {children}
    </StorageContext.Provider>
  );
};

export default StorageContext;
