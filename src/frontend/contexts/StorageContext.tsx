"use client";

import React, { createContext, useContext, useCallback, useState, useEffect, useRef } from 'react';
import { saveSettingsChange, StorageKey } from '@/utils/storage';
import { changeSharedValues, ValuesChanged } from '@/frontend/services/sharedValues';
import { createLogger } from '@/utils/logger';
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
  /** Values the person has seen since the page loaded them, so their change counts over these. */
  seen?: ValuesChangedMeanwhile['current'];
}

interface StorageContextType {
  setKey: (key: string) => Promise<void>;
  changeKey: (oldKey: string, newKey: string) => Promise<boolean>;
  verifyKey: (key: string) => Promise<boolean>;
  globalEnvVars: ShownValues;
  /** Saves `vars`, which holds only what the person changed, and removes `changes.removed`, all in one write. */
  setGlobalEnvVars: (vars: Record<string, ShownValue>, changes?: GlobalEnvChanges) => Promise<void>;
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
  // Track hydration status
  const [isHydrated, setIsHydrated] = useState(false);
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

  // Load application settings (speech + update + onboarding) directly so we can
  // tell a genuine persisted read from the locked (423) fallback. On success we
  // mark settingsHydrated true; on a non-ok response (e.g. 423 while encryption
  // is locked) we keep the defaults and leave settingsHydrated false so the
  // guided tour won't auto-start on fallback data.
  const loadSettings = useCallback(async (): Promise<Settings | undefined> => {
    const workspace = getSelectedWorkspace();
    const defaultSettings = createDefaultSettings();
    try {
      const response = await fetch(
        `/api/storage?key=${encodeURIComponent(StorageKey.SPEECH_SETTINGS)}&defaultValue=${encodeURIComponent(JSON.stringify(null))}`
      );
      if (!response.ok) {
        log.debug('loadSettings: settings read not ok, keeping defaults', { status: response.status });
        return undefined;
      }
      const data = await response.json();
      if (getSelectedWorkspace() !== workspace) return undefined;
      // Persist fresh-install defaults so backend-only feature checks see the
      // same values as the settings UI. Settings saved by now stay as they are.
      const loadedSettings = data.value ?? (mayNow('edit') ? await saveSettingsChange(defaultSettings, defaultSettings) : defaultSettings);
      if (getSelectedWorkspace() !== workspace) return undefined;
      log.debug('Loaded settings from storage', { settings: loadedSettings });
      setSettings(loadedSettings);
      setSettingsHydrated(true);
      return loadedSettings;
    } catch (error) {
      log.warn('loadSettings: failed to load settings:', error);
      return undefined;
    }
  }, []);

  const loadGlobalEnvVars = useCallback(async () => {
    const workspace = getSelectedWorkspace();
    try {
      const response = await fetch('/api/env?includeSecrets=false');
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const { variables = {} } = await response.json();
      if (getSelectedWorkspace() !== workspace) return;
      setGlobalEnvVarsState(variables);
    } catch (error) {
      log.error('Failed to load environment variables:', error);
    }
  }, []);

  // Re-read settings after the user unlocks USER-mode encryption: the initial
  // (locked) boot fell back to defaults with settingsHydrated=false, so this
  // pulls in the real persisted values (incl. onboarding.completed) once the
  // gated storage route succeeds.
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const onUnlocked = () => {
      log.info('Encryption unlocked signal received; reloading settings');
      void loadGlobalEnvVars();
      void loadSettings();
    };
    const unsubscribeWorkspace = onWorkspaceChanged(() => {
      setGlobalEnvVarsState({});
      setSettings(createDefaultSettings());
      setSettingsHydrated(false);
      void loadGlobalEnvVars();
      void loadSettings();
    });
    window.addEventListener(ENCRYPTION_UNLOCKED_EVENT, onUnlocked);
    return () => {
      unsubscribeWorkspace();
      window.removeEventListener(ENCRYPTION_UNLOCKED_EVENT, onUnlocked);
    };
  }, [loadGlobalEnvVars, loadSettings]);

  useEffect(() => {
    const loadData = async () => {
      await Promise.all([loadGlobalEnvVars(), loadSettings()]);
      setIsHydrated(true);
    };

    void makeSureFlujoStarts();
    void loadData();
  }, [loadGlobalEnvVars, loadSettings]);

  const setGlobalEnvVars = useCallback(async (
    vars: Record<string, ShownValue>,
    { removed = [], renames = {}, seen = {} }: GlobalEnvChanges = {},
  ) => {
    log.debug('setGlobalEnvVars: Entering method');
    try {
      // Use the server-side API to securely store environment variables
      setGlobalEnvVarsState(await changeSharedValues({
        action: 'setAll',
        variables: vars,
        remove: removed,
        renames,
        seen: Object.fromEntries([...Object.keys(vars), ...removed]
          .map((name) => [name, (Object.hasOwn(seen, name) ? seen[name] : globalEnvVars[name])?.revision ?? null])),
      }));
    } catch (error) {
      if (!(error instanceof ValuesChanged)) log.error('setGlobalEnvVars: Error setting environment variables:', error);
      throw error;
    }
  }, [globalEnvVars]);

  const earlierSaves = useRef<Promise<unknown>>(Promise.resolve());
  const updateSettings = useCallback((change: (current: Settings) => Settings) => {
    const workspace = getSelectedWorkspace();
    const save = earlierSaves.current.then(async () => {
      if (getSelectedWorkspace() !== workspace) throw new Error('The saved settings could not be read');
      const saved = await loadSettings();
      if (!saved || getSelectedWorkspace() !== workspace) throw new Error('The saved settings could not be read');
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
        isLoading: !isHydrated,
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
