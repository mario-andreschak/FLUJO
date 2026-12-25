import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { NextRequest, NextResponse } from 'next/server';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import {
  encryptWithPassword, decryptWithPassword, isEncryptionInitialized, initializeDefaultEncryption,
} from '@/utils/encryption/secure';
import { isSecretEnvVar } from '@/utils/shared/common';
import { MASKED_STRING } from '@/shared/types/constants';
import { createLogger } from '@/utils/logger';
import { workspaceAdminStepRefused } from '@/backend/services/accounts/workspaceAdminStep';
import { HostAccessRequiredError } from '@/backend/services/accounts/hostAccess';
import { appsKeepingSharedValues } from '@/backend/services/mcp/launchChange';
import { valuesChanged } from '@/backend/services/sharedValues/agreedPlaces';
import { startWaitingApps } from '@/backend/services/mcp/startWaitingApps';
import { v4 } from 'uuid';
import { readJsonBody } from '@/utils/http/jsonBody';
const uuidv4 = v4;

const log = createLogger('app/api/env/route');

// Define interfaces for the new environment variable structure
interface EnvVarMetadata {
  isSecret: boolean;
}

interface EnvVarWithMetadata {
  value: string;
  metadata: EnvVarMetadata;
}

/** Abort the whole update before storage is changed if any secret cannot be encrypted. */
async function encryptSecretForStorage(value: string): Promise<string> {
  try {
    if (!await isEncryptionInitialized() && !await initializeDefaultEncryption()) {
      throw new Error('Encryption initialization failed');
    }
    const encrypted = await encryptWithPassword(value);
    if (!encrypted) throw new Error('Encryption failed');
    return `encrypted:${encrypted}`;
  } catch {
    // Crypto errors may include their input. Keep both responses and logs free of it.
    throw new Error('Environment variable encryption failed. Unlock this workspace and retry; no variables were saved.');
  }
}

/** A value a local app starts with is changed only by who may change that app. */
async function saveSharedValues(
  before: Record<string, EnvVarWithMetadata>, after: Record<string, EnvVarWithMetadata>, renamed: ReadonlyMap<string, string> = new Map(),
): Promise<NextResponse> {
  const apps = await appsKeepingSharedValues(before, after);
  if (apps.length > 0) {
    const { code, status } = new HostAccessRequiredError('local-mcp-server-launch');
    return NextResponse.json({ error: `These apps start with a value you wanted to change: ${apps.join(', ')}. Only someone who may use the computer FLUJO runs on may change it.`, code, apps }, { status });
  }
  await valuesChanged({
    typed: Object.keys(after).filter(name => after[name].value !== before[name]?.value),
    renamed,
    removed: Object.keys(before).filter(name => !Object.hasOwn(after, name)),
  });
  await saveItem(StorageKey.GLOBAL_ENV_VARS, after);
  void startWaitingApps(before, after).catch((error) => log.warn('Apps that waited for a value start with their next use', error));
  return NextResponse.json({ success: true });
}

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

// Helper function to migrate old format to new format
function migrateToNewFormat(oldData: Record<string, string>): Record<string, EnvVarWithMetadata> {
  const newData: Record<string, EnvVarWithMetadata> = {};
  
  for (const [key, value] of Object.entries(oldData)) {
    // Determine if this is a secret based on the key or if it's already encrypted
    const isSecret = isSecretEnvVar(key) || 
                    (typeof value === 'string' && 
                     (value.startsWith('encrypted:') || value.startsWith('encrypted_failed:')));
    
    newData[key] = {
      value,
      metadata: {
        isSecret
      }
    };
  }
  
  return newData;
}

/**
 * API route for environment variable operations
 * This moves sensitive operations like encryption and decryption to the server
 */

// GET handler for retrieving environment variables
/** Accepted renames (new name → stored name) from a setAll body, for names that are being saved. */
function renamesFrom(renames: unknown, variables: Record<string, unknown>): Map<string, string> {
  const accepted = new Map<string, string>();
  if (!renames || typeof renames !== 'object') return accepted;
  for (const [newKey, oldKey] of Object.entries(renames)) {
    if (typeof oldKey === 'string' && oldKey && oldKey !== newKey && Object.hasOwn(variables, newKey)) {
      accepted.set(newKey, oldKey);
    }
  }
  return accepted;
}

function isPlaceholder(value: string): boolean {
  return value === '********' || value === MASKED_STRING;
}

async function GET_handler(req: NextRequest) {
  // Local-only: `?includeSecrets=true` decrypts and returns plaintext API keys,
  // so a cross-origin browser must never reach the decrypt path (#141). Reject
  // before any crypto/lock work.
  const notLocal = assertLocalRequest(req);
  if (notLocal) return notLocal;

  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  // Multi-user mode (#575): plain-text secrets are a workspace `admin` step.
  // Team members use the keys in runs but see them masked. No-op while off.
  if (new URL(req.url).searchParams.get('includeSecrets') === 'true') {
    const refused = await workspaceAdminStepRefused();
    if (refused) return refused;
  }

  const requestId = uuidv4();
  log.debug(`Handling GET request [${requestId}]`);
  
  try {
    const url = new URL(req.url);
    const key = url.searchParams.get('key');
    const includeSecrets = url.searchParams.get('includeSecrets') === 'true';
    
    // Load all environment variables
    const rawEnvVars = await loadItem<Record<string, string> | Record<string, EnvVarWithMetadata>>(
      StorageKey.GLOBAL_ENV_VARS, 
      {}
    );
    
    // Check if we need to migrate from old format to new format
    const envVars = isNewFormat(rawEnvVars) 
      ? rawEnvVars 
      : migrateToNewFormat(rawEnvVars as Record<string, string>);
    
    // If a specific key is requested, return just that value
    if (key) {
      log.debug(`Getting specific env var: ${key} [${requestId}]`);
      const envVar = envVars[key];
      
      if (!envVar) {
        return NextResponse.json({ value: undefined });
      }
      
      const value = envVar.value;
      const isSecret = envVar.metadata.isSecret;
      
      // If the value is encrypted (starts with 'encrypted:'), decrypt it
      if (value && typeof value === 'string' && value.startsWith('encrypted:')) {
        // Only decrypt if includeSecrets is true
        if (includeSecrets) {
          log.debug(`Decrypting secret env var: ${key} [${requestId}]`);
          const encryptedValue = value.substring(10); // Remove 'encrypted:' prefix
          const decryptedValue = await decryptWithPassword(encryptedValue);
          return NextResponse.json({ 
            value: decryptedValue,
            metadata: { isSecret }
          });
        } else {
          // Return a placeholder for secret values
          return NextResponse.json({ 
            value: '********',
            metadata: { isSecret }
          });
        }
      }
      
      // Check if this is a failed encryption marker
      if (value && typeof value === 'string' && value.startsWith('encrypted_failed:')) {
        log.debug(`Found failed encryption marker for: ${key} [${requestId}]`);
        // Always return asterisks for failed encryptions
        return NextResponse.json({ 
          value: '********',
          metadata: { isSecret }
        });
      }
      
      // Return the value as-is if it's not encrypted
      return NextResponse.json({ 
        value,
        metadata: { isSecret }
      });
    }
    
    // If no specific key is requested, return all environment variables
    // Process each variable to handle encrypted values
    const processedEnvVars: Record<string, { value: string, metadata: EnvVarMetadata }> = {};
    
    for (const [varKey, envVar] of Object.entries(envVars)) {
      const value = envVar.value;
      const isSecret = envVar.metadata.isSecret;
      
      if (value && typeof value === 'string') {
        if (value.startsWith('encrypted:')) {
          // Only decrypt if includeSecrets is true
          if (includeSecrets) {
            log.debug(`Decrypting secret env var: ${varKey} [${requestId}]`);
            const encryptedValue = value.substring(10); // Remove 'encrypted:' prefix
            const decryptedValue = await decryptWithPassword(encryptedValue);
            processedEnvVars[varKey] = {
              value: decryptedValue || '',
              metadata: { isSecret }
            };
          } else {
            // Return a placeholder for secret values
            processedEnvVars[varKey] = {
              value: '********',
              metadata: { isSecret }
            };
          }
        } else if (value.startsWith('encrypted_failed:')) {
          // Always return asterisks for failed encryptions
          processedEnvVars[varKey] = {
            value: '********',
            metadata: { isSecret }
          };
        } else {
          // Not encrypted, return as-is
          processedEnvVars[varKey] = {
            value,
            metadata: { isSecret }
          };
        }
      } else {
        // Handle null or undefined values
        processedEnvVars[varKey] = {
          value: value || '',
          metadata: { isSecret }
        };
      }
    }
    
    return NextResponse.json({ variables: processedEnvVars });
  } catch (error) {
    log.error('Environment variables API error:', error);
    return NextResponse.json({ 
      error: `Internal server error: ${error instanceof Error ? error.message : 'Unknown error'}` 
    }, { status: 500 });
  }
}

// POST handler for setting environment variables
async function POST_handler(req: NextRequest) {
  // Local-only: this route persists (and encrypts) env vars, so reject
  // cross-origin / DNS-rebinding callers first (#141).
  const notLocal = assertLocalRequest(req);
  if (notLocal) return notLocal;

  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  const requestId = uuidv4();
  log.debug(`Handling POST request [${requestId}]`);
  
  try {
    const jsonBody = await readJsonBody(req);
    if (!jsonBody.ok) return jsonBody.response;
    const { action, key, value, metadata, variables, renames, remove } = jsonBody.value;
    
    // Load current environment variables
    const rawEnvVars = await loadItem<Record<string, string> | Record<string, EnvVarWithMetadata>>(
      StorageKey.GLOBAL_ENV_VARS, 
      {}
    );
    
    // Check if we need to migrate from old format to new format
    const envVars = isNewFormat(rawEnvVars) 
      ? rawEnvVars as Record<string, EnvVarWithMetadata>
      : migrateToNewFormat(rawEnvVars as Record<string, string>);
    
    if (action === 'set') {
      log.debug(`Setting single env var: ${key} [${requestId}]`);
      // Set a single environment variable
      if (!key) {
        return NextResponse.json({ error: 'Key is required' }, { status: 400 });
      }
      
      // Get the isSecret flag from metadata or fall back to checking the key
      const isSecret = metadata?.isSecret ?? isSecretEnvVar(key);
      const stringValue = String(value || '');
      const changed = { ...envVars };
      
      // Silently ignore the placeholder value
      if (stringValue === '********') {
        log.debug(`Ignoring placeholder value for: ${key} [${requestId}]`);
        return NextResponse.json({ success: true });
      }
      
      // If it's a secret and not already a binding reference, encrypt it
      if (isSecret && stringValue && !stringValue.startsWith('${global:')) {
        log.debug(`Encrypting secret env var: ${key} [${requestId}]`);
        changed[key] = {
          value: await encryptSecretForStorage(stringValue),
          metadata: { isSecret }
        };
      } else {
        // Store non-secret values as-is
        changed[key] = {
          value: stringValue,
          metadata: { isSecret }
        };
      }
      
      // Save the updated environment variables
      return await saveSharedValues(envVars, changed);
    } else if (action === 'setAll') {
      log.debug(`Setting multiple env vars [${requestId}]`);
      // Set multiple environment variables at once
      if (!variables || typeof variables !== 'object') {
        return NextResponse.json({ error: 'Variables object is required' }, { status: 400 });
      }
      
      // Process each variable
      const varsToStore: Record<string, EnvVarWithMetadata> = { ...envVars };
      const renamedFrom = renamesFrom(renames, variables);
      const kept = new Map<string, string>();
      
      for (const [varKey, varData] of Object.entries(variables)) {
        const varRecord = varData && typeof varData === 'object'
          ? varData as Record<string, unknown>
          : undefined;
        // Extract value and metadata from the variable data
        const varValue = varRecord && 'value' in varRecord
          ? varRecord.value
          : varData;
          
        const rawMetadata = varRecord && 'metadata' in varRecord
          ? varRecord.metadata
          : { isSecret: isSecretEnvVar(varKey) };
        const varMetadata = rawMetadata && typeof rawMetadata === 'object'
          ? rawMetadata as { isSecret?: unknown }
          : undefined;
        
        // Get the isSecret flag from metadata
        const isSecret = typeof varMetadata?.isSecret === 'boolean'
          ? varMetadata.isSecret
          : isSecretEnvVar(varKey);
        const stringValue = String(varValue || '');
        
        // A renamed secret arrives masked: copy its stored value to the new name. The old name stays,
        // because agents and apps may still point at it; the person removes it when nothing does.
        const oldKey = renamedFrom.get(varKey);
        if (oldKey && isPlaceholder(stringValue)) {
          const original = envVars[oldKey];
          if (!original) {
            return NextResponse.json({
              error: `"${oldKey}" is no longer stored, so "${varKey}" has no value to keep. Type the value again.`,
            }, { status: 409 });
          }
          const stillSecret = isSecret || original.metadata?.isSecret === true || original.value.startsWith('encrypted');
          varsToStore[varKey] = { ...original, metadata: { isSecret: stillSecret } };
          kept.set(varKey, oldKey);
          continue;
        }

        // Silently ignore the placeholder value
        if (stringValue === '********') {
          log.debug(`Ignoring placeholder value for: ${varKey} [${requestId}]`);
          continue; // Skip this variable and move to the next one
        }
        
        // If it's a secret and not already a binding reference, encrypt it
        if (isSecret && stringValue && !stringValue.startsWith('${global:')) {
          log.debug(`Encrypting secret env var: ${varKey} [${requestId}]`);
          varsToStore[varKey] = {
            value: await encryptSecretForStorage(stringValue),
            metadata: { isSecret }
          };
        } else {
          // Store non-secret values as-is
          varsToStore[varKey] = {
            value: stringValue,
            metadata: { isSecret }
          };
        }
      }
      
      for (const removedKey of Array.isArray(remove) ? remove : []) {
        if (typeof removedKey === 'string' && !Object.hasOwn(variables, removedKey)) delete varsToStore[removedKey];
      }

      // Save the updated environment variables
      return await saveSharedValues(envVars, varsToStore, kept);
    } else if (action === 'delete') {
      log.debug(`Deleting env var: ${key} [${requestId}]`);
      // Delete an environment variable
      if (!key) {
        return NextResponse.json({ error: 'Key is required' }, { status: 400 });
      }
      
      const { [key as string]: _removed, ...rest } = envVars;
      return await saveSharedValues(envVars, rest);
    } else {
      log.warn(`Invalid action: ${action} [${requestId}]`);
      return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
    }
  } catch (error) {
    log.error('Environment variables API error:', error);
    return NextResponse.json({ 
      error: `Internal server error: ${error instanceof Error ? error.message : 'Unknown error'}` 
    }, { status: 500 });
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
