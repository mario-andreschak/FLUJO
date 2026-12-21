import { createHash } from 'node:crypto';
import path from 'node:path';
import { DEFAULT_WORKSPACE, getWorkspaceDataDir } from '@/utils/workspace';
import { readStableFile } from '@/utils/readStableFile';
import {
  CODEX_AUTH_SOURCE_FILE, CodexAuthInspectionError, WORKSPACE_CODEX_AUTH_SOURCE, isChatGptAuthCache, readCodexAuthForTransfer,
  userCodexHome,
} from '@/backend/services/model/adapters/codexAuth';
import { admitCodexDirectory, readCodexRuntimeFile, writeCodexRuntimeFile } from '@/backend/services/model/adapters/codexRuntimeFiles';
import type { FleetLoginEnvelope } from '@/shared/types/fleet';
import { FleetError } from './errors';

/**
 * The ChatGPT Codex login FLUJO itself uses: `auth.json` in the default workspace's private Codex home
 * (`<data>/workspaces/default-workspace/db/codex-runtime`), seeded from `~/.codex/auth.json` unless the
 * workspace owns its login (`flujo-auth-source.json` says `workspace`). Reading never refreshes anything.
 */

export interface CodexLogin {
  bytes: Buffer;
  /** `last_refresh` inside the login, as milliseconds; 0 when it has none. */
  refreshedAt: number;
  lastRefresh?: string;
  /** sha256 of the whole login. */
  hash: string;
  /** sha256 of its refresh token, to recognise a token that a newer login already replaced. */
  refreshTokenHash: string;
}

const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');

export function describeCodexLogin(bytes: Buffer): CodexLogin {
  if (!isChatGptAuthCache(bytes)) {
    throw FleetError.of('INVALID_REQUEST', 'That is not a ChatGPT Codex login.', {
      action: 'Sign in to Codex with your ChatGPT account on the machine that copies it, then copy again.',
    });
  }
  const auth = JSON.parse(bytes.toString('utf8')) as { last_refresh?: unknown; tokens: { refresh_token: string } };
  const lastRefresh = typeof auth.last_refresh === 'string' ? auth.last_refresh : undefined;
  const parsed = lastRefresh ? Date.parse(lastRefresh) : NaN;
  return {
    bytes,
    refreshedAt: Number.isFinite(parsed) ? parsed : 0,
    ...(lastRefresh ? { lastRefresh } : {}),
    hash: sha256(bytes),
    refreshTokenHash: sha256(auth.tokens.refresh_token),
  };
}

/** The login this FLUJO uses now, or null when it has none. */
export async function readCodexLogin(): Promise<CodexLogin | null> {
  try {
    return describeCodexLogin(await readCodexAuthForTransfer(DEFAULT_WORKSPACE));
  } catch (error) {
    if (error instanceof CodexAuthInspectionError && error.reasonCode === 'login-missing') return null;
    if (error instanceof FleetError) throw error;
    throw FleetError.of('INTERNAL', 'FLUJO could not read its Codex login.', { detail: (error as Error).message });
  }
}

function codexHome(): string {
  return path.join(getWorkspaceDataDir(DEFAULT_WORKSPACE), 'db', 'codex-runtime');
}

/**
 * Which source FLUJO should read the stored login from. A copy owns its login. A home that follows
 * `~/.codex/auth.json` keeps following it: the source names the host login it was seeded from, so FLUJO keeps
 * using the newer private login until the person signs in on the host again.
 */
async function sourceFor(home: string, guard: () => Promise<void>, ownLogin: boolean): Promise<string> {
  if (ownLogin) return JSON.stringify(WORKSPACE_CODEX_AUTH_SOURCE);
  const current = await readCodexRuntimeFile(home, path.join(home, CODEX_AUTH_SOURCE_FILE), 4096, guard)
    .then(bytes => JSON.parse(bytes.toString('utf8')) as { source?: unknown }, () => undefined);
  if (current?.source === 'workspace') return JSON.stringify(WORKSPACE_CODEX_AUTH_SOURCE);
  const host = await readStableFile(path.join(userCodexHome(), 'auth.json'), 1024 * 1024).catch(() => undefined);
  return host
    ? JSON.stringify({ version: 1, source: 'host', sourceHash: sha256(host) })
    : JSON.stringify(WORKSPACE_CODEX_AUTH_SOURCE);
}

/** Stores a login as the one FLUJO uses. `ownLogin`: this machine holds a copy whose home is another machine. */
export async function writeCodexLogin(bytes: Buffer, ownLogin: boolean): Promise<void> {
  describeCodexLogin(bytes);
  try {
    const home = codexHome();
    const guard = await admitCodexDirectory(home, true);
    const source = await sourceFor(home, guard, ownLogin);
    await writeCodexRuntimeFile(home, path.join(home, 'auth.json'), bytes, guard);
    await writeCodexRuntimeFile(home, path.join(home, CODEX_AUTH_SOURCE_FILE), source, guard);
  } catch (error) {
    throw FleetError.of('INTERNAL', 'FLUJO could not save the Codex login.', { detail: (error as Error).message });
  }
}

export function envelopeOf(login: CodexLogin): FleetLoginEnvelope {
  return { login: 'codex', auth: login.bytes.toString('base64'), ...(login.lastRefresh ? { lastRefresh: login.lastRefresh } : {}) };
}

export function loginFromEnvelope(envelope: unknown): CodexLogin {
  const value = envelope as Partial<FleetLoginEnvelope> | null;
  if (!value || value.login !== 'codex' || typeof value.auth !== 'string' || value.auth.length > 1_500_000) {
    throw FleetError.of('INVALID_REQUEST', 'The Codex login did not arrive complete.');
  }
  return describeCodexLogin(Buffer.from(value.auth, 'base64'));
}
