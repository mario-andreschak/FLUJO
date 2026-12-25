// Mark this file as a client component
'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { StorageKey, type Settings } from '../../shared/types/storage';
import { createLogger } from '@/utils/logger';

// Create a logger instance for this file
const log = createLogger('utils/storage/frontend.ts');

// Despite its historical name, this hook persists through the server storage
// API. Workspace isolation is supplied by the request's `workspace` parameter,
// so callers must pass the base enum key rather than a browser-storage suffix.
export function useLocalStorage<T>(
  key: StorageKey,
  initialValue: T,
): [T, (value: T) => void, boolean] {
  log.verbose('useLocalStorage: Entering method'); // Changed to verbose
  const [storedValue, setStoredValue] = useState<T>(initialValue);
  const [isLoading, setIsLoading] = useState(true);

  // Mirror of storedValue so the (memoized) setter can resolve a functional
  // update against the latest value without taking storedValue as a dependency
  // (which would make setValue change identity on every render).
  const storedValueRef = useRef(storedValue);
  useEffect(() => {
    storedValueRef.current = storedValue;
  }, [storedValue]);

  const chosenSinceLoadRef = useRef(false);
  useEffect(() => {
    chosenSinceLoadRef.current = false;
    const loadValue = async () => {
      log.verbose('loadValue: Entering method'); // Changed to verbose
      try {
        const response = await fetch(`/api/storage?key=${encodeURIComponent(key)}&defaultValue=${encodeURIComponent(JSON.stringify(initialValue))}`);
        const data = await response.json();
        if (response.ok && !chosenSinceLoadRef.current) {
          setStoredValue(data.value);
        }
      } catch (error) {
        log.warn(`Error reading storage key "${key}":`, error);
      } finally {
        setIsLoading(false);
      }
    };

    loadValue();
  }, [key]); // Remove initialValue from dependencies to prevent infinite loop

  // Stable identity (depends only on `key`) so consumers can safely list it in
  // effect/useCallback dependency arrays — like React's own useState setter.
  // An unstable setter here previously cascaded through the Chat component's
  // memoized fetch callbacks and re-fired its data-loading effect on every
  // render (thousands of requests / UI flashing).
  const setValue = useCallback(async (value: T) => {
    log.verbose('setValue: Entering method'); // Changed to verbose
    try {
      const valueToStore = value instanceof Function ? (value as (prev: T) => T)(storedValueRef.current) : value;
      chosenSinceLoadRef.current = true;
      setStoredValue(valueToStore);

      const response = await fetch('/api/storage', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          key,
          value: valueToStore,
        }),
      });

      if (!response.ok) {
        throw new Error('Failed to save value');
      }
    } catch (error) {
      log.warn(`Error setting storage key "${key}":`, error);
    }
  }, [key]);

  return [storedValue, setValue, isLoading];
}

/** A refused or failed save, with the server's reason code when it gave one. */
export class StorageSaveError extends Error {
  constructor(readonly status: number, readonly code?: string) {
    super('Failed to save item');
    this.name = 'StorageSaveError';
  }
}

async function post<Answer>(body: unknown): Promise<Answer> {
  try {
    const response = await fetch('/api/storage', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const { code } = await response.json().catch(() => ({})) as { code?: string };
      throw new StorageSaveError(response.status, code);
    }
    return await response.json();
  } catch (error) {
    log.error('Error saving to storage:', error);
    throw error;
  }
}

export const saveItem = async <T,>(key: StorageKey, value: T): Promise<void> => {
  await post({ key, value });
};

/** Saves what is different between `base` and `value`. What others saved meanwhile stays; gives back what is saved now. */
export const saveSettingsChange = async (base: Settings, value: Settings): Promise<Settings> =>
  (await post<{ value: Settings }>({ key: StorageKey.SPEECH_SETTINGS, base, value })).value;

export const loadItem = async <T,>(key: StorageKey, defaultValue: T): Promise<T> => {
  log.verbose('loadItem: Entering method'); // Changed to verbose
  try {
    const response = await fetch(`/api/storage?key=${encodeURIComponent(key)}&defaultValue=${encodeURIComponent(JSON.stringify(defaultValue))}`);
    if (!response.ok) {
      throw new Error('Failed to load item');
    }
    const data = await response.json();
    return data.value;
  } catch (error) {
    log.error('Error loading from storage:', error);
    return defaultValue;
  }
};

export const clearItem = async (key: StorageKey): Promise<void> => {
  log.verbose('clearItem: Entering method'); // Changed to verbose
  try {
    const response = await fetch(`/api/storage?key=${encodeURIComponent(key)}`, {
      method: 'DELETE',
    });

    if (!response.ok) {
      throw new Error('Failed to clear item');
    }
  } catch (error) {
    log.error('Error clearing storage item:', error);
    throw error;
  }
};
