import { createLogger } from '@/utils/logger';
import { resolveGlobalVars, resolveAndDecryptApiKey as resolveAndDecryptApiKeyUtil } from '@/backend/utils/resolveGlobalVars';
import {
  encryptWithPassword,
  decryptWithPassword,
  isEncryptionInitialized,
  initializeDefaultEncryption as secureInitializeDefaultEncryption
} from '@/utils/encryption/secure';

// Create a logger instance for this file
const log = createLogger('backend/services/model/encryption');

/**
 * Initialize default encryption
 * This now uses the more robust implementation from secure.ts
 */
async function initializeDefaultEncryption(): Promise<boolean> {
  log.debug('initializeDefaultEncryption: Entering method');
  try {
    // Use the secure.ts implementation
    const success = await secureInitializeDefaultEncryption();
    
    if (success) {
      log.info('initializeDefaultEncryption: Default encryption initialized successfully');
    } else {
      log.error('initializeDefaultEncryption: Failed to initialize default encryption');
    }
    
    return success;
  } catch (error) {
    log.error('initializeDefaultEncryption: Failed to initialize default encryption:', error);
    return false;
  }
}

/**
 * Encrypt an API key
 * Always encrypts sensitive data, never returns plain text
 */
export async function encryptApiKey(apiKey: string): Promise<string> {
  log.debug('encryptApiKey: Entering method');
  try {
    // Check if the apiKey is empty or undefined
    if (!apiKey || apiKey.trim() === '') {
      log.warn('encryptApiKey: Empty API key provided');
      return '';
    }
    
    // First check if encryption is initialized
    const isEncrypted = await isEncryptionConfigured();
    
    if (!isEncrypted) {
      // If encryption is not set up, initialize default encryption
      log.warn('encryptApiKey: Encryption is not configured, initializing default encryption');
      
      // Initialize default encryption
      const initialized = await initializeDefaultEncryption();
      if (!initialized) {
        throw new Error('Could not initialize credential encryption');
      }
    }
    
    // Use the encryption utility from secure.ts
    const encryptedKey = await encryptWithPassword(apiKey);
    if (!encryptedKey) {
      throw new Error('Could not encrypt credential');
    }
    
    return `encrypted:${encryptedKey}`;
    
  } catch (error) {
    log.error('encryptApiKey: Credential was not saved because encryption failed');
    throw new Error('Credential encryption failed. Unlock this workspace and retry; the previous credential has been retained.', { cause: error });
  }
}

/**
 * Decrypt an API key
 * This should only be used for server-side API calls, never for UI display
 */
export async function decryptApiKey(encryptedApiKey: string): Promise<string | null> {
  log.debug('decryptApiKey: Entering method');
  try {
    // Check if this is a global variable reference
    if (encryptedApiKey && encryptedApiKey.startsWith('${global:')) {
      // Resolve the global variable
      const resolvedVars = await resolveGlobalVars({ key: encryptedApiKey }) as Record<string, string>;
      return resolvedVars.key;
    }
    
    // Check if this is a failed encryption marker
    if (encryptedApiKey && encryptedApiKey.startsWith('encrypted_failed:')) {
      // Read-only compatibility for historical plaintext records. Explicitly
      // re-saving the model or signing in again encrypts the replacement; no
      // new credential write may produce this legacy representation.
      return encryptedApiKey.substring('encrypted_failed:'.length);
    }

    // Strip the `encrypted:` envelope that `encryptApiKey` adds. `decryptWithPassword`
    // expects a bare `iv:ciphertext` pair and splits on ':', so leaving the prefix in
    // place yields three parts and it bails out with "Invalid ciphertext format".
    // Other call sites (resolveGlobalVars, /api/env) strip this themselves before
    // decrypting; doing it here makes decryptApiKey the exact inverse of encryptApiKey
    // for callers that hand over a stored value as-is.
    const ciphertext = encryptedApiKey?.startsWith('encrypted:')
      ? encryptedApiKey.substring('encrypted:'.length)
      : encryptedApiKey;

    // Use the decryption utility from secure.ts
    return await decryptWithPassword(ciphertext);
  } catch (error) {
    log.warn('decryptApiKey: Failed to decrypt API key:', error);
    return null;
  }
}

/**
 * Resolve and decrypt an API key
 * This handles both global variables and encrypted keys
 * 
 * This implementation delegates to the more robust implementation in resolveGlobalVars.ts
 * which properly handles recursive resolution and decryption
 */
export async function resolveAndDecryptApiKey(encryptedApiKey: string): Promise<string | null> {
  log.debug('resolveAndDecryptApiKey: Entering method');
  try {
    // Call the implementation in resolveGlobalVars.ts
    return await resolveAndDecryptApiKeyUtil(encryptedApiKey);
  } catch (error) {
    log.warn('resolveAndDecryptApiKey: Failed to resolve or decrypt API key:', error);
    return null;
  }
}

/**
 * Check if encryption is configured
 * This checks if encryption is set up without exposing the actual key
 * Now uses isEncryptionInitialized from secure.ts
 */
async function isEncryptionConfigured(): Promise<boolean> {
  log.debug('isEncryptionConfigured: Entering method');
  try {
    // Use the secure.ts implementation
    return await isEncryptionInitialized();
  } catch (error) {
    log.warn('isEncryptionConfigured: Failed to check encryption status:', error);
    return false;
  }
}
