import { withWorkspaceRoute } from '@/app/api/_workspace';
import { NextRequest, NextResponse } from 'next/server';
import { 
  initializeEncryption,
  initializeDefaultEncryption,
  changeEncryptionPassword, 
  encryptWithPassword, 
  decryptWithPassword, 
  verifyPassword,
  isEncryptionInitialized,
  isUserEncryptionEnabled,
  getEncryptionType,
  getEncryptionStatus,
  authenticate,
  logout,
  EncryptionLockedError,
  CredentialMigrationRequiredError
} from '@/utils/encryption/secure';
import { onUnlocked } from '@/backend/init';
import { replaceDefaultPassword } from '@/backend/services/workspace/credentialMigration';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';
import { whoUnlocksTheKeys } from '@/backend/services/accounts/keyHolders';
import { workspaceAdminStepRefused } from '@/backend/services/accounts/workspaceAdminStep';
import { v4 as uuidv4 } from 'uuid';
import { readJsonBody } from '@/utils/http/jsonBody';

const log = createLogger('app/api/encryption/secure/route');

const statusResponse = async () => {
  const status = await getEncryptionStatus();
  const unlockedBy = status.locked ? await whoUnlocksTheKeys() : undefined;
  return NextResponse.json({ ...status, ...(unlockedBy && { unlockedBy }) }, { headers: { 'Cache-Control': 'no-store' } });
};

async function GET_handler(req: NextRequest) {
  return assertLocalRequest(req) ?? statusResponse();
}

async function POST_handler(req: NextRequest) {
  const requestId = uuidv4();
  // log.info(`Handling secure encryption request`, { requestId });

  // Defense-in-depth (#142): the fail-closed origin guard in `src/middleware.ts`
  // already blocks cross-origin / DNS-rebinding callers, but this route handles
  // secrets (initialize / authenticate / change_password / encrypt), so keep an
  // in-handler localhost check as a second layer.
  const notLocal = assertLocalRequest(req);
  if (notLocal) return notLocal;

  try {
    const jsonBody = await readJsonBody(req);
    if (!jsonBody.ok) return jsonBody.response;
    const { action, password, oldPassword, newPassword, data, token } = jsonBody.value;

    if (!action) {
      log.error(`Missing action parameter`, { requestId });
      return NextResponse.json({ error: 'Action is required' }, { status: 400 });
    }

    // Multi-user mode (#575): choosing or changing the workspace password is a
    // workspace `admin` step (owner or admin). The automatic default setup
    // (`initialize_default`) stays open: it never replaces an existing setup.
    if (action === 'initialize' || action === 'change_password') {
      const refused = await workspaceAdminStepRefused();
      if (refused) return refused;
    }

      // Handle different actions
    switch (action) {
      case 'status':
        return await statusResponse();
      case 'initialize':
        log.info(`Processing initialize action`, { requestId }); // Keep as info
        if (!password) {
          log.error(`Missing password parameter`, { requestId });
          return NextResponse.json({ error: 'Password is required' }, { status: 400 });
        }
        
        const initialized = await initializeEncryption(password).then(
          async ok => ok && await authenticate(password) !== null,
          async (error: unknown) => {
            if (!(error instanceof CredentialMigrationRequiredError)) throw error;
            await replaceDefaultPassword(password);
            return await authenticate(password) !== null;
          },
        );
        if (!initialized) {
          log.error(`Failed to initialize encryption`, { requestId });
          return NextResponse.json({ error: 'Failed to initialize encryption' }, { status: 500 });
        }
        
        log.info(`Encryption initialized successfully`, { requestId });
        onUnlocked().catch(error => log.error(`Post-unlock service startup failed`, { requestId, error }));
        return NextResponse.json({ success: true });
        
      case 'initialize_default':
        log.info(`Processing initialize_default action`, { requestId }); // Keep as info
        const defaultInitialized = await initializeDefaultEncryption();
        if (!defaultInitialized) {
          log.error(`Failed to initialize default encryption`, { requestId });
          return NextResponse.json({ error: 'Failed to initialize default encryption' }, { status: 500 });
        }
        
        log.info(`Default encryption initialized successfully`, { requestId });
        return NextResponse.json({ success: true });
        
      case 'change_password':
        log.info(`Processing change_password action`, { requestId }); // Keep as info
        if (!oldPassword || !newPassword) {
          log.error(`Missing password parameters`, { requestId });
          return NextResponse.json({ error: 'Old and new passwords are required' }, { status: 400 });
        }
        
        const changed = await changeEncryptionPassword(oldPassword, newPassword);
        if (!changed) {
          log.error(`Failed to change encryption password`, { requestId });
          return NextResponse.json({ error: 'Failed to change encryption password' }, { status: 500 });
        }
        
        log.info(`Encryption password changed successfully`, { requestId });
        return NextResponse.json({ success: true });
        
      case 'authenticate':
        log.info(`Processing authenticate action`, { requestId }); // Keep as info
        if (!password) {
          log.error(`Missing password parameter`, { requestId });
          return NextResponse.json({ error: 'Password is required' }, { status: 400 });
        }
        
        const authToken = await authenticate(password);
        if (!authToken) {
          log.error(`Authentication failed`, { requestId });
          // Brute-force hardening: a small fixed delay on failed unlock attempts.
          // PBKDF2 already makes each guess expensive; this adds a floor without
          // leaking timing about the password. The password itself is never logged.
          await new Promise((resolve) => setTimeout(resolve, 500));
          return NextResponse.json({ error: 'Authentication failed' }, { status: 401 });
        }
        
        log.info(`Authentication successful`, { requestId });
        // Stage 3 (#78): the process just gained the unlock DEK, so start the
        // MCP servers + scheduler that were deferred at boot while locked. Fire
        // and forget — the unlock response must not wait on server startup;
        // onUnlocked is idempotent and a no-op in DEFAULT mode.
        onUnlocked().catch(error =>
          log.error(`Post-unlock service startup failed`, { requestId, error })
        );
        return NextResponse.json({ success: true, token: authToken });
        
      case 'logout':
        log.info(`Processing logout action`, { requestId }); // Keep as info
        if (!token) {
          log.error(`Missing token parameter`, { requestId });
          return NextResponse.json({ error: 'Token is required' }, { status: 400 });
        }
        
        const loggedOut = await logout(token);
        log.info(`Logout completed`, { requestId, success: loggedOut });
        return NextResponse.json({ success: loggedOut });
        
      case 'encrypt':
        log.debug(`Processing encrypt action`, { requestId, hasToken: !!token, hasPassword: !!password }); // Keep as debug for start
        if (!data) {
          log.error(`Missing data parameter for encryption`, { requestId });
          return NextResponse.json({ error: 'Data is required' }, { status: 400 });
        }
        
        // Try to use token first, then password, then default encryption
        let encrypted;
        if (token) {
          encrypted = await encryptWithPassword(data, token, true);
        } else if (password) {
          encrypted = await encryptWithPassword(data, password, false);
        } else {
          encrypted = await encryptWithPassword(data);
        }
        
        if (!encrypted) {
          log.error(`Failed to encrypt data`, { requestId });
          return NextResponse.json({ error: 'Failed to encrypt data' }, { status: 500 });
        }
        
        log.debug(`Data encrypted successfully`, { requestId }); // Changed to debug
        return NextResponse.json({ result: encrypted });
        
      case 'verify_password':
        log.debug(`Processing verify_password action`, { requestId }); // Keep as debug for start
        if (!password) {
          log.error(`Missing password parameter`, { requestId });
          return NextResponse.json({ error: 'Password is required' }, { status: 400 });
        }
        
        const verifyResult = await verifyPassword(password);
        if (verifyResult.valid) {
          // Same unlock transition as `authenticate` (verifyPassword set the
          // server unlock DEK): start the deferred MCP/scheduler services.
          onUnlocked().catch(error =>
            log.error(`Post-unlock service startup failed`, { requestId, error })
          );
        }
        log.debug(`Password verification completed`, { requestId, valid: verifyResult.valid }); // Changed to debug
        return NextResponse.json({ 
          valid: verifyResult.valid,
          token: verifyResult.token // Return the token if password is valid
        });
        
      case 'check_initialized':
        log.debug(`Processing check_initialized action`, { requestId }); // Keep as debug for start
        const isInitialized = await isEncryptionInitialized();
        log.debug(`Initialization check completed`, { requestId, isInitialized }); // Keep as debug
        return NextResponse.json({ initialized: isInitialized });
        
      case 'check_user_encryption':
        log.debug(`Processing check_user_encryption action`, { requestId }); // Keep as debug for start
        const isUserEnabled = await isUserEncryptionEnabled();
        log.debug(`User encryption check completed`, { requestId, isUserEnabled }); // Keep as debug
        return NextResponse.json({ userEncryption: isUserEnabled });
        
      case 'get_encryption_type':
        log.debug(`Processing get_encryption_type action`, { requestId }); // Keep as debug for start
        const encryptionType = await getEncryptionType();
        log.debug(`Encryption type check completed`, { requestId, encryptionType }); // Keep as debug
        return NextResponse.json({ type: encryptionType });
        
      default:
        log.error(`Invalid action`, { requestId });
        return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
    }
  } catch (error) {
    if (error instanceof CredentialMigrationRequiredError) return NextResponse.json({
      error: 'Credential migration is required.', code: 'credential_migration_required', remediation: error.message,
    }, { status: 409, headers: { 'Cache-Control': 'no-store' } });
    if (error instanceof EncryptionLockedError) return NextResponse.json({
      error: 'Private encryption must be initialized or unlocked before accessing credentials.',
      code: 'encryption_locked',
    }, { status: 423 });
    log.error(`Error processing request`, { requestId });
    return NextResponse.json({ 
      error: 'Encryption operation failed.'
    }, { status: 500 });
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
