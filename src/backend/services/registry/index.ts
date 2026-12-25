/**
 * Package-registry account service (issue #197).
 *
 * Owns the FLUJO-side account lifecycle for the hosted package registry:
 * sign-up/login, email-confirmation state, encrypted JWT/refresh-token storage,
 * silent refresh-on-401, and gated publishing. Tokens are encrypted at rest with
 * the SAME path as model API keys and are NEVER returned to the browser in full
 * (`getAccountStatus` returns masked metadata only).
 *
 * Node-only. All persistence goes through `saveItem`/`loadItem`; all network
 * traffic through `packageRegistryClient` (mockable network boundary).
 */
import { createLogger } from '@/utils/logger';
import { saveItem, loadItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import { encryptApiKey, decryptApiKey } from '@/backend/services/model/encryption';
import { MASKED_API_KEY } from '@/shared/types/constants';
import {
  DEFAULT_REGISTRY_URL,
  type StoredRegistryAccount,
  type RegistrySettings,
  type RegistryAccountStatus,
  type RegistryAuthAction,
  type RegistryAuthResult,
  type RegistryPublishResult,
  type RegistryDeleteResult,
  type RegistryOAuthProvider,
} from '@/shared/types/registry';
import * as client from '@/backend/utils/packageRegistryClient';
import type { RegistryAuthPayload } from '@/backend/utils/packageRegistryClient';
import { buildAuthorizeUrl, exchangeAuthorizationCode } from '@/backend/services/registry/oauth-adapter';
import { randomBytes, createHash } from 'crypto';
import { moveOutOfRuntimeEnvironment } from '@/backend/services/runtimeEnvironment';
import { getCurrentWorkspace, listWorkspaces, runWithWorkspace } from '@/utils/workspace';
import { canonicalRegistryBaseUrl, isSameRegistryDestination } from '@/backend/utils/registryDestination';

const log = createLogger('backend/services/registry');
const DESTINATION_CHANGED = 'The package registry changed. Sign in to the selected registry again.';

const EMPTY_ACCOUNT: StoredRegistryAccount = {
  email: '',
  publisherHandle: null,
  isConfirmed: false,
  expiresAt: null,
  accessToken: '',
  refreshToken: '',
};

async function loadStored(): Promise<StoredRegistryAccount> {
  return loadItem<StoredRegistryAccount>(StorageKey.REGISTRY_ACCOUNT, EMPTY_ACCOUNT);
}

async function persist(account: StoredRegistryAccount): Promise<void> {
  await saveItem(StorageKey.REGISTRY_ACCOUNT, account);
}

/** Compute the Unix-ms expiry from either an absolute `expires_at` or relative `expires_in`. */
function computeExpiry(payload: RegistryAuthPayload): number | null {
  if (typeof payload.expires_at === 'number') {
    // Treat < 1e12 as seconds (Supabase convention) and normalize to ms.
    return payload.expires_at < 1e12 ? payload.expires_at * 1000 : payload.expires_at;
  }
  if (typeof payload.expires_in === 'number') {
    return Date.now() + payload.expires_in * 1000;
  }
  return null;
}

/**
 * Encrypt + store the tokens/metadata returned by an auth call.
 *
 * `options.authMethod` records how the session was established (defaults to the
 * previously-stored method, so a silent token refresh never clobbers it).
 * `options.linkedProvider` merges an OAuth provider into the account's linked set
 * (display/telemetry only — never a token). (#207)
 */
async function storeTokens(
  email: string,
  payload: RegistryAuthPayload,
  registryBaseUrl: string,
  options?: { authMethod?: 'password' | 'oauth'; linkedProvider?: RegistryOAuthProvider },
): Promise<StoredRegistryAccount> {
  const stored = await loadStored();
  const existing = isSameRegistryDestination(stored.registryBaseUrl, registryBaseUrl) ? stored : EMPTY_ACCOUNT;
  const linkedProviders = new Set<RegistryOAuthProvider>(existing.linkedProviders ?? []);
  if (options?.linkedProvider) linkedProviders.add(options.linkedProvider);
  const account: StoredRegistryAccount = {
    email: payload.email || email,
    publisherHandle: payload.publisher_handle ?? null,
    isConfirmed: payload.is_confirmed ?? true,
    expiresAt: computeExpiry(payload),
    accessToken: payload.access_token ? await encryptApiKey(payload.access_token) : '',
    refreshToken: payload.refresh_token ? await encryptApiKey(payload.refresh_token) : '',
    registryBaseUrl,
    authMethod: options?.authMethod ?? existing.authMethod ?? 'password',
    ...(linkedProviders.size ? { linkedProviders: Array.from(linkedProviders) } : {}),
  };
  await persist(account);
  return account;
}

/** Masked, browser-safe view of the stored account. */
function toStatus(account: StoredRegistryAccount): RegistryAccountStatus {
  const hasToken = Boolean(account.accessToken);
  return {
    signedIn: hasToken,
    email: account.email || null,
    publisherHandle: account.publisherHandle,
    isConfirmed: account.isConfirmed,
    hasToken,
    token: hasToken ? MASKED_API_KEY : '',
    ...(account.linkedProviders && account.linkedProviders.length
      ? { linkedProviders: account.linkedProviders }
      : {}),
  };
}

/**
 * Masked, browser-safe view of the stored account, verified against the real
 * decryptability of the token (not just presence of the ciphertext string).
 * `toStatus()`'s `hasToken` check alone can't tell a usable token from stale/
 * undecryptable ciphertext (e.g. left over from an encryption-key change), which
 * showed the account as "signed in" while `publish()` still threw
 * `NotAuthenticatedError`.
 */
export async function getAccountStatus(): Promise<RegistryAccountStatus> {
  const selected = await client.resolveRegistryBaseUrl();
  const account = await loadStored();
  if (!isSameRegistryDestination(account.registryBaseUrl, selected)) return toStatus(EMPTY_ACCOUNT);
  let visibleAccount = account;
  if (account.accessToken) {
    const decrypted = await decryptApiKey(account.accessToken);
    if (!decrypted) {
      visibleAccount = { ...account, accessToken: '' };
    }
  }
  if (!isSameRegistryDestination(account.registryBaseUrl, await client.resolveRegistryBaseUrl())) {
    return toStatus(EMPTY_ACCOUNT);
  }
  return toStatus(visibleAccount);
}

async function acquiredAccountResult(account: StoredRegistryAccount): Promise<RegistryAuthResult> {
  const selected = await client.resolveRegistryBaseUrl();
  if (!isSameRegistryDestination(account.registryBaseUrl, selected)) {
    return { status: 'error', message: DESTINATION_CHANGED };
  }
  return { status: 'authenticated', account: toStatus(account) };
}

/**
 * Sign up or log in. On success stores encrypted tokens; when the registry
 * reports the email is not yet confirmed, records a pending (token-less) account
 * and returns `confirmation_required` so the UI can prompt to confirm/resend.
 */
export async function authenticate(
  email: string,
  password: string,
  mode: RegistryAuthAction,
  handle?: string,
): Promise<RegistryAuthResult> {
  const registryBaseUrl = await client.resolveRegistryBaseUrl();
  const { status, body } =
    mode === 'signup'
      ? await client.signup(email, password, handle || '', registryBaseUrl)
      : await client.login(email, password, registryBaseUrl);

  if (status === 0) {
    return { status: 'error', message: 'Could not reach the package registry.' };
  }

  // Signup with email confirmation (or a login before confirmation) returns no
  // session and asks the user to confirm their email first.
  const confirmationRequired =
    body?.needs_confirmation === true ||
    body?.is_confirmed === false ||
    (status === 403 && /confirm/i.test(body?.error || body?.message || '')) ||
    (mode === 'signup' && !body?.access_token && status >= 200 && status < 300);

  if (status >= 200 && status < 300 && body?.access_token) {
    const account = await storeTokens(email, body, registryBaseUrl, { authMethod: 'password' });
    return acquiredAccountResult(account);
  }

  if (confirmationRequired) {
    // Persist a pending account so the UI can show the "confirm your email"
    // banner and resend without re-typing the address. No tokens are stored.
    await persist({
      ...EMPTY_ACCOUNT,
      email: body?.email || email,
      isConfirmed: false,
      registryBaseUrl,
    });
    return {
      status: 'confirmation_required',
      account: await getAccountStatus(),
      message: 'Check your inbox to confirm your email before publishing.',
    };
  }

  return {
    status: 'error',
    message: body?.error || body?.message || `Registry responded with status ${status}.`,
  };
}

/** Clear the stored account/tokens (log out). */
export async function logout(): Promise<void> {
  await persist({ ...EMPTY_ACCOUNT });
}

// ---------------------------------------------------------------------------
// OAuth provider sign-in (issue #207)
//
// The hosted registry (#196) brokers the GitHub/Google flow; FLUJO is a public
// initiator that never holds a provider secret and only stores the registry
// token it receives (same shape/encryption as the email/password flow).
//
// State + PKCE verifier are kept SERVER-SIDE in a short-TTL, single-use in-memory
// map keyed by an opaque `state`. The callback validates and consumes them; a
// client-supplied `state` alone is never trusted. Nothing here is ever logged.
// ---------------------------------------------------------------------------

interface OAuthPendingSession {
  provider: RegistryOAuthProvider;
  codeVerifier: string;
  redirectUri: string;
  createdAt: number;
  workspace: string;
  registryBaseUrl: string;
}

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes.
const oauthSessions = new Map<string, OAuthPendingSession>();

function pruneExpiredOAuthSessions(): void {
  const now = Date.now();
  for (const [state, session] of oauthSessions) {
    if (now - session.createdAt > OAUTH_STATE_TTL_MS) oauthSessions.delete(state);
  }
}

/** Generate a single-use PKCE verifier + S256 challenge (RFC 7636). */
function generatePkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

/**
 * Begin an OAuth sign-in: mint state + PKCE, stash them server-side, and return
 * the registry authorize URL for the browser to navigate to. `redirectUri` is
 * our own callback route (computed by the route from the request origin).
 */
export async function beginOAuth(
  provider: RegistryOAuthProvider,
  redirectUri: string,
): Promise<{ authorizationUrl: string; state: string }> {
  const registryBaseUrl = await client.resolveRegistryBaseUrl();
  pruneExpiredOAuthSessions();
  const state = randomBytes(24).toString('base64url');
  const { verifier, challenge } = generatePkce();
  oauthSessions.set(state, {
    provider,
    codeVerifier: verifier,
    redirectUri,
    createdAt: Date.now(),
    workspace: getCurrentWorkspace(),
    registryBaseUrl,
  });
  const authorizationUrl = await buildAuthorizeUrl({ provider, redirectUri, state, codeChallenge: challenge }, registryBaseUrl);
  return { authorizationUrl, state };
}

/**
 * Complete an OAuth sign-in from the callback: validate + CONSUME the state
 * (single-use, even on failure), exchange the code via the adapter, and store
 * the encrypted tokens with `authMethod: 'oauth'`. Returns a browser-safe result
 * (never a token).
 */
export async function completeOAuth(code: string, state: string): Promise<RegistryAuthResult> {
  pruneExpiredOAuthSessions();
  const session = state ? oauthSessions.get(state) : undefined;

  if (!code || !session) {
    return { status: 'error', message: 'Your sign-in session expired or was invalid. Please try again.' };
  }
  if (session.workspace !== getCurrentWorkspace()) {
    return { status: 'error', message: 'The sign-in callback targeted a different workspace.' };
  }
  // Single-use after workspace validation: a callback cannot consume another
  // workspace's pending session by changing its workspace query parameter.
  oauthSessions.delete(state);
  const selected = await client.resolveRegistryBaseUrl();
  if (!isSameRegistryDestination(session.registryBaseUrl, selected)) {
    return { status: 'error', message: DESTINATION_CHANGED };
  }

  const { status, body } = await exchangeAuthorizationCode({
    code,
    codeVerifier: session.codeVerifier,
    redirectUri: session.redirectUri,
    provider: session.provider,
  }, session.registryBaseUrl);

  if (status === 0) {
    return { status: 'error', message: 'Could not reach the package registry.' };
  }
  if (status >= 200 && status < 300 && body?.access_token) {
    const account = await storeTokens(body.email || '', body, session.registryBaseUrl, {
      authMethod: 'oauth',
      linkedProvider: session.provider,
    });
    log.info('Completed registry OAuth sign-in.');
    return acquiredAccountResult(account);
  }
  return {
    status: 'error',
    message: body?.error || body?.message || `Registry responded with status ${status}.`,
  };
}

/** Resolve the workspace bound to an opaque, still-live OAuth state token. */
export function pendingOAuthWorkspace(state: string): string | undefined {
  pruneExpiredOAuthSessions();
  return state ? oauthSessions.get(state)?.workspace : undefined;
}

/** Resend the confirmation email for the stored (or provided) address. */
export async function resendConfirmation(email?: string): Promise<{ success: boolean; message?: string }> {
  const registryBaseUrl = await client.resolveRegistryBaseUrl();
  const account = await loadStored();
  const storedEmail = isSameRegistryDestination(account.registryBaseUrl, registryBaseUrl) ? account.email : '';
  const address = (email || storedEmail || '').trim();
  if (!address) {
    return { success: false, message: 'No email address on file to resend confirmation to.' };
  }
  const { status, body } = await client.resendConfirmation(address, registryBaseUrl);
  if (status >= 200 && status < 300) return { success: true };
  return { success: false, message: body?.error || body?.message || `Registry responded with status ${status}.` };
}

/**
 * Request a password-reset email for the given address (issue #206). Proxies
 * the hosted registry's Supabase reset flow: FLUJO only forwards the request;
 * the registry sends the link and the password change happens on its own hosted
 * page. No token is issued or returned. The plaintext email is NEVER logged.
 */
export async function requestPasswordReset(email: string): Promise<{ success: boolean; message?: string }> {
  const address = (email || '').trim();
  if (!address) {
    return { success: false, message: 'Enter the email address for your registry account.' };
  }
  const { status, body } = await client.requestPasswordReset(address);
  if (status >= 200 && status < 300) {
    log.info('Requested password reset for registry account.');
    return { success: true };
  }
  log.info(`Password reset request returned status ${status}.`);
  return { success: false, message: body?.error || body?.message || `Registry responded with status ${status}.` };
}

/**
 * Run an authenticated registry call, decrypting the stored access token. On a
 * 401 it attempts one silent refresh (re-storing the rotated tokens) and
 * retries; if refresh fails it clears the tokens so the UI forces re-auth.
 * Throws `NotAuthenticatedError` when no token is stored.
 */
export class NotAuthenticatedError extends Error {
  constructor() {
    super('Not signed in to the package registry.');
    this.name = 'NotAuthenticatedError';
  }
}

async function withAccessToken<T>(
  call: (token: string, registryBaseUrl: string) => Promise<client.RegistryHttpResponse<T>>,
): Promise<client.RegistryHttpResponse<T>> {
  const registryBaseUrl = await client.resolveRegistryBaseUrl();
  const account = await loadStored();
  if (!isSameRegistryDestination(account.registryBaseUrl, registryBaseUrl)) {
    throw new NotAuthenticatedError();
  }
  if (!account.accessToken) {
    log.warn('withAccessToken: no accessToken stored; treating as signed out.');
    throw new NotAuthenticatedError();
  }

  const accessToken = await decryptApiKey(account.accessToken);
  if (!accessToken) {
    log.warn('withAccessToken: stored accessToken could not be decrypted; treating as signed out.');
    throw new NotAuthenticatedError();
  }

  let result = await call(accessToken, registryBaseUrl);
  if (result.status !== 401) return result;

  // Access token rejected — try a single silent refresh.
  if (account.refreshToken) {
    const refreshToken = await decryptApiKey(account.refreshToken);
    if (refreshToken) {
      const refreshed = await client.refresh(refreshToken, registryBaseUrl);
      if (refreshed.status >= 200 && refreshed.status < 300 && refreshed.body?.access_token) {
        const updated = await storeTokens(account.email, {
          ...refreshed.body,
          // Preserve metadata the refresh response may omit.
          email: refreshed.body.email || account.email,
          publisher_handle: refreshed.body.publisher_handle ?? account.publisherHandle ?? undefined,
          is_confirmed: refreshed.body.is_confirmed ?? account.isConfirmed,
        }, registryBaseUrl);
        const freshToken = await decryptApiKey(updated.accessToken);
        if (freshToken) {
          result = await call(freshToken, registryBaseUrl);
          return result;
        }
      }
    }
  }

  // Refresh unavailable or failed — force re-auth by clearing tokens.
  log.warn('Registry access token rejected and refresh failed; clearing stored session.');
  await logout();
  return result;
}

/** Map a registry publish HTTP status to a friendly result code. */
function mapPublishError(status: number, message: string): RegistryPublishResult {
  if (status === 401) return { ok: false, code: 'unauthorized', error: 'Your registry session expired. Please log in again.' };
  if (status === 403) return { ok: false, code: 'unconfirmed', error: 'Confirm your email address before publishing.' };
  if (status === 409) return { ok: false, code: 'name_collision', error: message || 'A package with this name/version already exists.' };
  if (status === 400 || status === 422) return { ok: false, code: 'validation', error: message || 'The package manifest was rejected by the registry.' };
  if (status === 0) return { ok: false, code: 'error', error: 'Could not reach the package registry.' };
  return { ok: false, code: 'error', error: message || `Registry responded with status ${status}.` };
}

/** Publish a manifest; requires a confirmed, signed-in account. */
export async function publish(manifest: unknown): Promise<RegistryPublishResult> {
  try {
    const { status, body } = await withAccessToken((token, registryBaseUrl) => client.publishPackage(manifest, token, registryBaseUrl));
    if (status >= 200 && status < 300) {
      return {
        ok: true,
        id: body?.id,
        name: body?.name,
        version: body?.version,
        url: body?.url,
      };
    }
    return mapPublishError(status, body?.error || body?.message || '');
  } catch (err) {
    if (err instanceof NotAuthenticatedError) {
      return { ok: false, code: 'not_authenticated', error: 'Sign in to the package registry before publishing.' };
    }
    log.error('Unexpected error publishing package', err instanceof Error ? err.message : err);
    return { ok: false, code: 'error', error: 'Unexpected error publishing package.' };
  }
}

/** Delete a published package; the hosted registry verifies token ownership. */
export async function deletePublishedPackage(packageId: string): Promise<RegistryDeleteResult> {
  const id = packageId.trim();
  if (!id) {
    return { ok: false, code: 'validation', error: 'A package id is required.' };
  }

  try {
    // Fail locally as defense-in-depth; the hosted registry performs the same
    // ownership check against the JWT and remains authoritative.
    const account = await loadStored();
    const idOwner = id.split('/')[0]?.replace(/^@/, '').toLowerCase();
    const accountOwner = account.publisherHandle?.replace(/^@/, '').toLowerCase();
    if (accountOwner && idOwner !== accountOwner) {
      return { ok: false, code: 'forbidden', error: 'You can only delete packages you own.' };
    }

    const { status, body } = await withAccessToken((token, registryBaseUrl) => client.deletePackage(id, token, registryBaseUrl));
    if (status >= 200 && status < 300) return { ok: true };

    const message = body?.error || body?.message || '';
    if (status === 401) {
      return { ok: false, code: 'unauthorized', error: 'Your registry session expired. Please log in again.' };
    }
    if (status === 403) {
      return { ok: false, code: 'forbidden', error: 'You can only delete packages you own.' };
    }
    if (status === 404) {
      return { ok: false, code: 'not_found', error: message || 'The package no longer exists.' };
    }
    if (status === 400 || status === 422) {
      return { ok: false, code: 'validation', error: message || 'The registry rejected the package id.' };
    }
    if (status === 0) {
      return { ok: false, code: 'error', error: 'Could not reach the package registry.' };
    }
    return { ok: false, code: 'error', error: message || `Registry responded with status ${status}.` };
  } catch (err) {
    if (err instanceof NotAuthenticatedError) {
      return { ok: false, code: 'not_authenticated', error: 'Sign in to the package registry before deleting a package.' };
    }
    log.error('Unexpected error deleting package', err instanceof Error ? err.message : err);
    return { ok: false, code: 'error', error: 'Unexpected error deleting package.' };
  }
}

/** Read the (non-secret) registry settings, filling the effective default. */
export async function getSettings(): Promise<{
  baseUrl: string; usingDefault: boolean; defaultUrl: string; setByAdministrator?: boolean;
}> {
  if (process.env.FLUJO_REGISTRY_BASE_URL?.trim()) {
    return {
      baseUrl: await client.resolveRegistryBaseUrl(),
      usingDefault: false,
      defaultUrl: DEFAULT_REGISTRY_URL,
      setByAdministrator: true,
    };
  }
  const settings = await loadItem<RegistrySettings>(StorageKey.REGISTRY_SETTINGS, {});
  const configured = settings?.baseUrl?.trim() || '';
  return {
    baseUrl: configured || DEFAULT_REGISTRY_URL,
    usingDefault: configured.length === 0,
    defaultUrl: DEFAULT_REGISTRY_URL,
  };
}

/** Earlier versions kept a package address of the whole installation under Settings, Advanced. */
export async function takeOverAdvancedRegistryAddress(): Promise<void> {
  await moveOutOfRuntimeEnvironment('FLUJO_REGISTRY_BASE_URL', async address => {
    for (const { name } of await listWorkspaces()) {
      const { success, message } = await runWithWorkspace(name, () => saveSettings(address));
      if (!success) log.warn('The address for packages from Advanced settings was not taken over', { address, workspace: name, message });
    }
  });
}

/** Validate + persist the registry base URL. Blank clears the override. */
export async function saveSettings(baseUrl: string): Promise<{ success: boolean; message?: string }> {
  const trimmed = (baseUrl || '').trim();
  const canonical = trimmed ? canonicalRegistryBaseUrl(trimmed) : '';
  if (canonical === null) {
    return { success: false, message: 'Registry URL must be an absolute http(s) base URL without credentials, query, or fragment.' };
  }
  await saveItem<RegistrySettings>(StorageKey.REGISTRY_SETTINGS, { baseUrl: canonical });
  return { success: true };
}
