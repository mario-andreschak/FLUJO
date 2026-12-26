import { v4 as uuidv4 } from 'uuid';
import { createLogger } from '@/utils/logger';
import { DEFAULT_WORKSPACE, getCurrentWorkspace, runWithWorkspace } from '@/utils/workspace';
import { tellChange } from '@/utils/workspaceChanges';
import { invalidateOperatorKeyring } from './operatorKeyringCache';

const log = createLogger('utils/encryption/session');

// Session store for encryption keys
interface EncryptionSession {
  /** Workspace that issued the token; tokens are never portable across it. */
  workspace?: string;
  token: string;
  dek: string; // Versioned keyring, or the effective v1 key as hex during upgrade.
  createdAt: number; // Timestamp when the session was created
  lastUsed: number; // Timestamp when the session was last used
}

// Session expiration time (2 hours)
const SESSION_EXPIRATION_MS = 2 * 60 * 60 * 1000;

export interface WorkerTransferProvenance {
  workspace: string;
  root: string;
  rootDevice: string;
  rootInode: string;
  keyId: string;
  metadataRevision: string;
}

declare global {
  // The 2-hour token sessions used by the UI unlock dialog. Global-backed so
  // that Next.js dev-mode HMR (which can duplicate this module) does not create
  // a split-brain where different routes see different session stores.
  var __flujo_encryption_sessions: Map<string, EncryptionSession> | undefined;
  var __flujo_encryption_sessions_by_workspace:
    Map<string, Map<string, EncryptionSession>> | undefined;
  // The process-wide server unlock state: the serialized plaintext keyring that
  // was recovered when the user authenticated. Non-expiring — cleared only when
  // the process exits. Also global-backed to survive HMR module duplication so
  // routes never see a locked/unlocked split-brain.
  var __flujo_server_dek: string | null | undefined;
  var __flujo_server_deks_by_workspace: Map<string, string | null> | undefined;
  var __flujo_worker_transfer_provenance: Map<string, WorkerTransferProvenance> | undefined;
}

function sessionsForWorkspace(workspace = getCurrentWorkspace()): Map<string, EncryptionSession> {
  // Preserve the legacy globals for the default workspace: HMR and existing
  // test reset hooks deliberately treat these names as the authoritative store.
  if (workspace === DEFAULT_WORKSPACE) {
    return global.__flujo_encryption_sessions ??
      (global.__flujo_encryption_sessions = new Map());
  }
  const stores = global.__flujo_encryption_sessions_by_workspace ??
    (global.__flujo_encryption_sessions_by_workspace = new Map());
  let sessions = stores.get(workspace);
  if (!sessions) {
    sessions = new Map();
    stores.set(workspace, sessions);
  }
  return sessions;
}

function serverDeks(): Map<string, string | null> {
  return global.__flujo_server_deks_by_workspace ??
    (global.__flujo_server_deks_by_workspace = new Map());
}

/**
 * Create a new encryption session
 * @param dek The Data Encryption Key to store in the session
 * @returns The session token
 */
export function createSession(dek: string): string {
  invalidateOperatorKeyring();
  // Generate a unique token
  const token = uuidv4();
  const now = Date.now();
  
  // Create the session
  const session: EncryptionSession = {
    workspace: getCurrentWorkspace(),
    token,
    dek,
    createdAt: now,
    lastUsed: now
  };
  
  // Store the session
  sessionsForWorkspace().set(token, session);
  log.info('Created encryption session');
  
  // Schedule cleanup of expired sessions
  scheduleCleanup();
  
  return token;
}

/**
 * Get the DEK from a session
 * @param token The session token
 * @returns The DEK or null if the session is invalid or expired
 */
export function getDekFromSession(token: string): string | null {
  // Get the session
  const workspace = getCurrentWorkspace();
  const sessions = sessionsForWorkspace(workspace);
  const session = sessions.get(token);
  if (!session || (session.workspace ?? DEFAULT_WORKSPACE) !== workspace) {
    log.warn('Encryption session not found');
    return null;
  }
  
  // Check if the session has expired
  const now = Date.now();
  if (now - session.createdAt > SESSION_EXPIRATION_MS) {
    log.warn('Encryption session expired');
    sessions.delete(token);
    invalidateOperatorKeyring();
    return null;
  }
  
  // Update the last used timestamp
  session.lastUsed = now;
  
  return session.dek;
}

/**
 * Invalidate a session
 * @param token The session token
 */
export function invalidateSession(token: string): void {
  const sessions = sessionsForWorkspace();
  if (sessions.has(token)) {
    sessions.delete(token);
    invalidateOperatorKeyring();
    log.info('Invalidated encryption session');
  }
}

/**
 * Server unlock state
 * -------------------
 * Once the user authenticates, the plaintext DEK is held process-wide (with no
 * expiry) so that background/tokenless secret operations (env vars, model API
 * keys, global-var resolution) can use the correct USER DEK. This is the
 * authoritative backend-decryption source; the 2-hour token sessions above
 * remain only for the UI dialog flow.
 */

/**
 * Record the server unlock state.
 * @param dek A serialized v2 keyring or effective legacy key (hex string).
 */
export function unlockServer(dek: string): void {
  invalidateOperatorKeyring();
  const workspace = getCurrentWorkspace();
  global.__flujo_worker_transfer_provenance?.delete(workspace);
  if (workspace === DEFAULT_WORKSPACE) global.__flujo_server_dek = dek;
  else serverDeks().set(workspace, dek);
  tellChange('keys', workspace);
  log.info('Server encryption unlocked', { workspace });
}

/**
 * Clear the server unlock state (re-lock the server).
 */
export function lockServer(): void {
  invalidateOperatorKeyring();
  const workspace = getCurrentWorkspace();
  global.__flujo_worker_transfer_provenance?.delete(workspace);
  if (workspace === DEFAULT_WORKSPACE) global.__flujo_server_dek = null;
  else serverDeks().set(workspace, null);
  tellChange('keys', workspace);
  log.info('Server encryption locked', { workspace });
}

/**
 * Whether the server is currently locked (no unlock DEK present).
 */
export function isServerLocked(): boolean {
  return !getServerDek();
}

/**
 * Get the server unlock DEK, or null if the server is locked.
 */
export function getServerDek(): string | null {
  const workspace = getCurrentWorkspace();
  return workspace === DEFAULT_WORKSPACE
    ? global.__flujo_server_dek ?? null
    : serverDeks().get(workspace) ?? null;
}

/** Internal state installed only after secure.ts validates a worker transfer. */
export function recordWorkerTransferProvenance(value: WorkerTransferProvenance): void {
  if (value.workspace !== getCurrentWorkspace()) throw new Error('Worker transfer workspace mismatch');
  invalidateOperatorKeyring();
  (global.__flujo_worker_transfer_provenance ??= new Map()).set(value.workspace, Object.freeze({ ...value }));
}

export function getWorkerTransferProvenance(): Readonly<WorkerTransferProvenance> | undefined {
  return global.__flujo_worker_transfer_provenance?.get(getCurrentWorkspace());
}

/**
 * Clean up expired sessions
 */
function cleanupExpiredSessions(): void {
  const now = Date.now();
  let expiredCount = 0;

  const stores: Array<[string, Map<string, EncryptionSession> | undefined]> = [
    [DEFAULT_WORKSPACE, global.__flujo_encryption_sessions],
    ...Array.from(global.__flujo_encryption_sessions_by_workspace?.entries() ?? []),
  ];
  for (const [workspace, sessions] of stores) {
    if (!sessions) continue;
    let observedExpiry = false;
    for (const [token, session] of sessions.entries()) {
      if (now - session.createdAt > SESSION_EXPIRATION_MS) {
        sessions.delete(token);
        expiredCount++;
        observedExpiry = true;
      }
    }
    if (observedExpiry) runWithWorkspace(workspace, invalidateOperatorKeyring);
  }
  
  if (expiredCount > 0) {
    log.info(`Cleaned up ${expiredCount} expired encryption sessions`);
  }
}

/**
 * Schedule cleanup of expired sessions
 * This runs every hour to clean up expired sessions
 */
let cleanupInterval: NodeJS.Timeout | null = null;
function scheduleCleanup(): void {
  if (!cleanupInterval) {
    // Run cleanup every hour
    cleanupInterval = setInterval(cleanupExpiredSessions, 60 * 60 * 1000);
    // Ensure the interval doesn't prevent the process from exiting
    if (cleanupInterval.unref) {
      cleanupInterval.unref();
    }
  }
}
