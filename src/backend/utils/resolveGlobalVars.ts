import { createLogger } from '@/utils/logger';
import { loadItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import { decryptWithPassword } from '@/utils/encryption/secure';
import type { ValuePlace } from '@/shared/types/valuePlaces';
import { assertMayGoTo, SharedValueWaitsError } from '@/backend/services/sharedValues/agreedPlaces';

const log = createLogger('backend/utils/resolveGlobalVars');

// Define interfaces for the new environment variable structure
interface EnvVarMetadata {
  isSecret: boolean;
}

interface EnvVarWithMetadata {
  value: string;
  metadata: EnvVarMetadata;
}

/**
 * Where a resolved text goes. In a team a secret value needs somebody's yes for each place. `compared-here` is for a
 * text that never leaves this function's caller, such as a fingerprint; `no-secrets` leaves secret references as they are.
 */
export type GoesTo = ValuePlace | 'compared-here' | 'no-secrets';

/** The values apps share, as they are saved. */
export type SharedValues = Record<string, string> | Record<string, EnvVarWithMetadata>;

// Helper function to check if the stored data is in the new format
function isNewFormat(data: unknown): data is Record<string, EnvVarWithMetadata> {
  if (!data || typeof data !== 'object') return false;
  const record = data as Record<string, unknown>;
  return Object.values(record).every((entry) => {
    if (!entry || typeof entry !== 'object') return false;
    const value = entry as Record<string, unknown>;
    const metadata = value.metadata;
    return (
      typeof value.value === 'string' &&
      metadata !== null &&
      typeof metadata === 'object' &&
      typeof (metadata as Record<string, unknown>).isSecret === 'boolean'
    );
  });
}

/**
 * SERVER ONLY: Recursively resolve global variable references in a value
 * This function must only be used in server-side code.
 * 
 * Searches for patterns like ${global:VARIABLE_NAME} and replaces them
 * with the corresponding value from the global environment variables.
 * 
 * Handles encrypted global variables by decrypting them when needed.
 */
export async function resolveGlobalVars(
  value: unknown,
  to: GoesTo,
  sharedValues?: SharedValues,
): Promise<unknown> {
  log.debug('Entering resolveGlobalVars method');

  // Load global environment variables
  const rawEnvVars = sharedValues ?? await loadItem<SharedValues>(StorageKey.GLOBAL_ENV_VARS, {});
  
  // Check if we need to handle the new format
  const isNewFormatData = isNewFormat(rawEnvVars);
  log.debug(`Loaded ${Object.keys(rawEnvVars).length} global environment variables (${isNewFormatData ? 'new' : 'old'} format)`);
  
  // Extract values from the environment variables
  const globalEnvVars = new Map<string, string>();
  const secretGlobalVars = new Set<string>();
  
  if (isNewFormatData) {
    // New format with metadata
    const typedEnvVars = rawEnvVars as Record<string, EnvVarWithMetadata>;
    for (const [key, data] of Object.entries(typedEnvVars)) {
      globalEnvVars.set(key, data.value);
      if (data.metadata.isSecret) secretGlobalVars.add(key);
    }
  } else {
    // Old format (simple key-value pairs)
    for (const [key, value] of Object.entries(rawEnvVars as Record<string, string>)) {
      globalEnvVars.set(key, value);
    }
  }
  
  // Helper function to resolve a single string
  const resolveString = async (str: string): Promise<string> => {
    // Use a regex that captures the entire pattern including the braces
    const regex = /\$\{global:([^}]+)\}/g;
    const matches = str.match(regex);
    
    // If no matches, return the original string
    if (!matches) return str;
    
    // Process each match
    let result = str;
    for (const match of matches) {
      // Extract the variable key from the match
      const globalVarKey = match.substring(9, match.length - 1);
      
      const storedValue = globalEnvVars.get(globalVarKey);
      if (storedValue !== undefined) {
        let value = storedValue;

        // Prompt interpolation may resolve configuration globals, but must never
        // expose secrets to the model. Old-format encrypted values are treated
        // as secrets even though they do not carry metadata.
        if (secretGlobalVars.has(globalVarKey) || value.startsWith('encrypted:') || value.startsWith('encrypted_failed:')) {
          if (to === 'no-secrets') {
            log.debug(`Keeping secret global variable unresolved: ${globalVarKey}`);
            continue;
          }
          if (to !== 'compared-here') await assertMayGoTo(globalVarKey, to);
        }
        
        // Check if the value is encrypted
        if (value.startsWith('encrypted:')) {
          log.debug(`Decrypting encrypted global variable: ${globalVarKey}`);
          try {
            // Extract the encrypted value (remove 'encrypted:' prefix)
            const encryptedValue = value.substring(10);
            // Decrypt the value
            const decryptedValue = await decryptWithPassword(encryptedValue);
            
            if (decryptedValue) {
              value = decryptedValue;
              log.debug(`Successfully decrypted global variable: ${globalVarKey}`);
            } else {
              log.warn(`Failed to decrypt global variable: ${globalVarKey}`);
              // Keep the original reference if decryption fails
              continue;
            }
          } catch (error) {
            log.error(`Error decrypting global variable: ${globalVarKey}`, error);
            // Keep the original reference if decryption fails
            continue;
          }
        } else if (value.startsWith('encrypted_failed:')) {
          log.warn(`Skipping failed encrypted global variable: ${globalVarKey}`);
          // Keep the original reference for failed encryptions
          continue;
        }
        
        log.debug(`Resolved global variable: ${globalVarKey}`);
        // A replacer function keeps `$&`, `$$` and the like in the value as typed.
        result = result.replace(match, () => value);
      } else {
        log.warn(`Global variable not found: ${globalVarKey}`);
        // Keep original if not found (no replacement needed)
      }
    }
    
    return result;
  };
  
  // Recursively process the value
  const processValue = async (val: unknown): Promise<unknown> => {
    if (typeof val === 'string') {
      return await resolveString(val);
    } else if (Array.isArray(val)) {
      return await Promise.all(val.map(item => processValue(item)));
    } else if (val !== null && typeof val === 'object') {
      const result = new Map<string, unknown>();
      for (const [k, v] of Object.entries(val)) {
        result.set(k, await processValue(v));
      }
      return Object.fromEntries(result);
    }
    return val;
  };

  const result = await processValue(value);
  
  // Resolved values may contain decrypted credentials; log metadata only.
  log.debug('Completed global variable resolution');
  return result;
}

/** Resolve only globals safe to expose in model prompts. Secret references remain literal. */
export async function resolveNonSecretGlobalVars(value: unknown): Promise<unknown> {
  return resolveGlobalVars(value, 'no-secrets');
}

/**
 * Decrypts a text and fills in the shared values it names, also those these name, up to 10 levels deep.
 * What is not there stays as it is written. Nothing when something cannot be decrypted.
 */
async function fillIn(value: string, to: GoesTo, depth: number, sharedValues?: SharedValues): Promise<string | null> {
  log.debug(`Entering fillIn method (depth: ${depth})`);
  
  // Check for empty input
  if (!value) {
    log.warn('Empty value provided');
    return null;
  }
  
  // Add depth limit to prevent infinite recursion
  if (depth >= 10) {
    log.warn('Maximum resolution depth reached (10)');
    return value;
  }
  
  let currentValue = value;
  
  // Step 1: Decrypt if encrypted
  if (currentValue.startsWith('encrypted:')) {
    log.debug(`Decrypting encrypted value at depth ${depth}`);
    try {
      const encryptedValue = currentValue.substring(10); // Remove 'encrypted:' prefix
      const decrypted = await decryptWithPassword(encryptedValue);
      
      if (decrypted) {
        log.debug(`Successfully decrypted value at depth ${depth}`);
        currentValue = decrypted;
      } else {
        log.warn(`Failed to decrypt value at depth ${depth}`);
        return null;
      }
    } catch (error) {
      log.error(`Error decrypting value at depth ${depth}:`, error);
      return null;
    }
  } else if (currentValue.startsWith('encrypted_failed:')) {
    log.warn(`Skipping failed encrypted value at depth ${depth}`);
    currentValue = currentValue.substring('encrypted_failed:'.length);
  }
  
  // Step 2: Resolve global variables
  if (currentValue.includes('${global:')) {
    log.debug(`Resolving global variables at depth ${depth}`);
    try {
      const resolved = await resolveGlobalVars(currentValue, to, sharedValues) as string;
      if (resolved !== currentValue) {
        log.debug(`Value changed after resolving globals at depth ${depth}, processing recursively`);
        return fillIn(resolved, to, depth + 1, sharedValues);
      }
    } catch (error) {
      if (error instanceof SharedValueWaitsError) throw error;
      log.error(`Error resolving global variables at depth ${depth}:`, error);
      return null;
    }
  }
  
  log.debug(`Completed fillIn at depth ${depth}`);
  return currentValue;
}

/** A key or another value ready for use, or null when it cannot be decrypted or names a shared value that is not there. */
export async function resolveAndDecryptApiKey(value: string, to: GoesTo, sharedValues?: SharedValues): Promise<string | null> {
  const filled = await fillIn(value, to, 0, sharedValues);
  if (!filled?.includes('${global:')) return filled;
  log.warn('A value names a shared value that is not there.');
  return null;
}

/** The names of the shared values that this text needs and that are not there. */
export async function sharedValuesMissingIn(value: string, sharedValues?: SharedValues): Promise<string[]> {
  const filled = await fillIn(value, 'compared-here', 0, sharedValues) ?? '';
  return [...filled.matchAll(/\$\{global:([^}]+)\}/g)].map(([, name]) => name);
}
