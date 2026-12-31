import { promises as fs, constants } from 'node:fs';
import path from 'node:path';
import omit from 'lodash/omit';
import { runtimeEnvironmentKeys, shippedDescriptorForConfig } from '@/backend/services/mcp/shippedServers';
import type { MCPStdioConfig } from '@/shared/types/mcp';
import { CREDENTIAL_STORES, StorageKey } from '@/shared/types/storage';
import { readPlainFile } from '@/utils/readPlainFile';
import { getDataDir } from '@/utils/paths';
import {
  assertValidWorkspaceName, freeWorkspaceFolder, getCurrentWorkspace, getWorkspaceDataDir, getWorkspaceDir, getWorkspacesDir, listWorkspaces,
  newWorkspaceMetadata, WORKSPACE_METADATA_FILE, WORKSPACE_SUBTREES, withWorkspaceNamespaceMutation,
} from '@/utils/workspace';
import { encodeOAuthValue, oauthTransferTag, OAUTH_CREDENTIAL_FORMAT, readSourceOAuthValue, readTransferredOAuthValue, type OAuthCredentialKind } from '@/utils/encryption/oauthCredentialEnvelope';
import { decryptWithPassword } from '@/utils/encryption/secure';
import { DEFAULT_PASSWORD, newKeyring, open, seal, wrapKeyring } from '@/utils/encryption/format';
import { openRecipientTransfer, RecipientTransferError, sealRecipientTransfer } from '@/utils/encryption/recipientTransfer';
import { assertLinkFreeFileParent, atomicWriteWithoutLinks } from './backupRestoreFs';
import { createUnfinishedFolder, TRANSFER_PREFIX } from './unfinishedFolders';
import { withWorkspaceRecoveryCapture } from './workspaceMutationGate';
import { mayStartHostProgram } from '../accounts/hostAccess';

const PURPOSE = 'flujo:secret:v2';
const LIFETIME_MS = 24 * 60 * 60 * 1000;
const secretFields = new Set(['apikey', 'password', 'passphrase', 'secret', 'token', 'privatekey', 'cookie', 'clientsecret', 'oauthclientsecret', 'accesstoken', 'authtoken', 'refreshtoken', 'idtoken', 'oauthcodeverifier', 'authorization']);
type Transform = (value: string, credential: boolean) => Promise<unknown>;
export type OAuthCredentialTransform = (kind: OAuthCredentialKind, stored: unknown) => Promise<unknown>;
const oauthFields = new Map<string, OAuthCredentialKind>([['oauthtokens', 'tokens'], ['oauthclientinformation', 'client'], ['oauthcodeverifier', 'verifier']]);

export function validateCredentialRecord(key: string, value: unknown) {
  if (!value || typeof value !== 'object') throw new RecipientTransferError();
  if (key === StorageKey.MODELS && !Array.isArray(value)) throw new RecipientTransferError();
  if (![StorageKey.MODELS, StorageKey.MCP_SERVERS].includes(key as StorageKey) && Array.isArray(value)) throw new RecipientTransferError();
  if (key === StorageKey.MODELS || key === StorageKey.MCP_SERVERS) {
    // MCP's durable format is keyed by server name; arrays remain readable for
    // existing transfer/legacy configuration fixtures.
    const entries = Array.isArray(value) ? value : Object.values(value);
    if (entries.some(entry => !entry || typeof entry !== 'object' || Array.isArray(entry))) throw new RecipientTransferError();
  }
  if (key === StorageKey.MCP_SERVERS && Array.isArray(value)) {
    const names = value.map(entry => entry.name);
    if (names.some(name => typeof name !== 'string' || !name.trim()) || new Set(names).size !== names.length) throw new RecipientTransferError();
    return Object.fromEntries(value.map(entry => [entry.name, entry]));
  }
  return value;
}

/** Inventory: model keys, registry tokens, MCP/OAuth fields, all env/header values, all envelopes. */
export async function transformCredentialValues(value: unknown, callback: Transform, credential = false, depth = 0, normalizeMaps = false, oauth?: OAuthCredentialTransform): Promise<unknown> {
  if (depth > 100) throw new RecipientTransferError();
  if (typeof value === 'string') return callback(value, credential);
  if (Array.isArray(value)) return Promise.all(value.map(item => transformCredentialValues(item, callback, credential, depth + 1, normalizeMaps, oauth)));
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  if (record.$flujoCredential === 1 && typeof record.plaintext === 'string' && Object.keys(record).length === 2) {
    return callback(record.plaintext, true);
  }
  const secretValue = credential || !!(record.metadata && typeof record.metadata === 'object'
    && (record.metadata as Record<string, unknown>).isSecret);
  const result: [string, unknown][] = [];
  for (const [name, item] of Object.entries(record)) {
    const normalized = name.replace(/[_-]/g, '').toLowerCase();
    const isMap = normalized === 'env' || normalized === 'headers';
    const oauthKind = oauthFields.get(normalized);
    const mapped = oauth && depth === 1 && oauthKind
      ? await oauth(oauthKind, item)
      : isMap && item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(await Promise.all(Object.entries(item).map(async ([key, entry]) => {
        const mapped = await transformCredentialValues(entry, callback, true, depth + 1, normalizeMaps, oauth);
        return [key, normalizeMaps ? typeof mapped === 'string'
          ? { value: mapped, metadata: { isSecret: true } }
          : { ...(mapped as Record<string, unknown>), metadata: { isSecret: true } } : mapped];
      })))
      : await transformCredentialValues(item, callback, secretFields.has(normalized) || (name === 'value' && secretValue), depth + 1, normalizeMaps, oauth);
    result.push([name, mapped]);
  }
  return Object.fromEntries(result);
}

async function sourceValue(value: string, credential: boolean): Promise<unknown> {
  if (value.startsWith('encrypted_failed:')) return { $flujoCredential: 1, plaintext: value.slice('encrypted_failed:'.length) };
  const ciphertext = value.startsWith('encrypted:') ? value.slice('encrypted:'.length)
    : value.startsWith('v2:') || /^[a-f0-9]{32}:[A-Za-z0-9+/]+={0,2}$/.test(value) ? value : undefined;
  if (ciphertext === undefined) return credential && value ? { $flujoCredential: 1, plaintext: value } : value;
  const plaintext = await decryptWithPassword(ciphertext);
  if (plaintext === null) throw new RecipientTransferError('unreadable-key');
  return { $flujoCredential: 1, plaintext };
}

export async function exportCredentialTransfer(passphrase: string): Promise<Buffer> {
  return withWorkspaceRecoveryCapture(async () => {
    const records: Record<string, unknown> = {};
    for (const key of CREDENTIAL_STORES) {
      const file = path.join(getWorkspaceDataDir(), 'db', `${key}.json`);
      let bytes: Buffer;
      try {
        bytes = await readPlainFile(file, {
          verifyPath: () => assertLinkFreeFileParent(getDataDir(), file) });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw new RecipientTransferError();
      }
      try {
        const record = validateCredentialRecord(key, JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
        const oauth: OAuthCredentialTransform = async (kind, stored) => oauthTransferTag(kind,
          await readSourceOAuthValue(kind, stored, getCurrentWorkspace(), async ciphertext => {
            const value = await decryptWithPassword(ciphertext); if (value === null) throw new RecipientTransferError('unreadable-key'); return value;
          }), getCurrentWorkspace());
        records[key] = await transformCredentialValues(record, sourceValue, false, 0, false, key === StorageKey.MCP_SERVERS ? oauth : undefined);
      }
      finally { bytes.fill(0); }
    }
    const now = Date.now();
    const bytes = Buffer.from(JSON.stringify({ version: 1, createdAt: now, expiresAt: now + LIFETIME_MS, records }));
    try { return await sealRecipientTransfer(bytes, passphrase); }
    finally { bytes.fill(0); }
  });
}

export async function restoreCredentialTransfer(envelope: Uint8Array, transferPassphrase: string,
  workspace: string, localPassphrase: string, options: {
    signal?: AbortSignal; checkpoint?: (step: string) => Promise<void>;
    /** Runs once the name is known to be free, right before anybody can see the workspace. */
    beforePublish?: (name: string) => Promise<void>;
  } = {}): Promise<{ workspace: string; leftOutApps: string[] }> {
  const wanted = assertValidWorkspaceName(workspace);
  if (typeof localPassphrase !== 'string' || localPassphrase.length < 12
      || Buffer.byteLength(localPassphrase) > 1024 || localPassphrase === DEFAULT_PASSWORD || localPassphrase === transferPassphrase) throw new RecipientTransferError();
  const plaintext = await openRecipientTransfer(envelope, transferPassphrase);
  let payload: { version: number; createdAt: number; expiresAt: number; records: Record<string, unknown> };
  try { payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext)); }
  finally { plaintext.fill(0); }
  const now = Date.now();
  if (!payload || payload.version !== 1 || !Number.isSafeInteger(payload.createdAt) || !Number.isSafeInteger(payload.expiresAt)
      || payload.expiresAt - payload.createdAt !== LIFETIME_MS
      || !payload.records || typeof payload.records !== 'object' || Array.isArray(payload.records)
      || Object.keys(payload.records).some(key => !(CREDENTIAL_STORES as readonly string[]).includes(key))) throw new RecipientTransferError('other-file');
  if (payload.createdAt > now + 60_000) throw new RecipientTransferError('other-clock');
  if (payload.expiresAt <= now) throw new RecipientTransferError('too-old');
  const isThere = (await listWorkspaces()).some(({ name: other }) => other.toLowerCase() === wanted.toLowerCase());
  const name = isThere ? wanted : await freeWorkspaceFolder(wanted);
  const ring = newKeyring();
  const metadata = await wrapKeyring(ring, 'user', localPassphrase, 'passphrase');
  const prepared = new Map<string, Buffer>();
  const allApps = payload.records[StorageKey.MCP_SERVERS];
  const { apps, leftOutApps } = await mayStartHostProgram()
    ? { apps: allApps, leftOutApps: [] }
    : await (await import('../mcp/serverConfigRestore')).appsToBringIn(allApps);
  for (const [key, record] of Object.entries(payload.records)) {
    const normalizedRecord = validateCredentialRecord(key, key === StorageKey.MCP_SERVERS ? apps : record);
    const encrypt = async (value: string, credential: boolean) => {
      if (!credential || !value || /^\$\{global:[^}]+\}$/.test(value)) return value;
      const ciphertext = seal(value, ring.activeKey, PURPOSE);
      if (open(ciphertext, ring.activeKey, PURPOSE) !== value) throw new RecipientTransferError();
      return `encrypted:${ciphertext}`;
    };
    const data = key === StorageKey.GLOBAL_ENV_VARS && normalizedRecord && typeof normalizedRecord === 'object' && !Array.isArray(normalizedRecord)
      ? Object.fromEntries(await Promise.all(Object.entries(normalizedRecord).map(async ([variable, value]) => {
        const mapped = await transformCredentialValues(value, encrypt, true, 0, true);
        if (typeof mapped === 'string') return [variable, { value: mapped, metadata: { isSecret: true } }];
        if (!mapped || typeof mapped !== 'object' || typeof (mapped as Record<string, unknown>).value !== 'string') throw new RecipientTransferError();
        return [variable, { ...(mapped as Record<string, unknown>), metadata: { isSecret: true } }];
      })))
      : await transformCredentialValues(normalizedRecord, encrypt, false, 0, true, key === StorageKey.MCP_SERVERS ? async (kind, stored) => {
        const value = await readTransferredOAuthValue(kind, stored, name);
        const serialized = encodeOAuthValue(kind, value, name);
        const ciphertext = seal(serialized, ring.activeKey, PURPOSE);
        if (open(ciphertext, ring.activeKey, PURPOSE) !== serialized) throw new RecipientTransferError();
        return { format: OAUTH_CREDENTIAL_FORMAT, ciphertext };
      } : undefined);
    // Transferred MCP configuration is dormant until recipient review.
    if (key === StorageKey.MCP_SERVERS && data && typeof data === 'object') {
      for (const server of Object.values(data)) {
        if (!server || typeof server !== 'object' || Array.isArray(server)) throw new RecipientTransferError();
        const app = server as MCPStdioConfig;
        app.disabled = true;
        if (shippedDescriptorForConfig(app)) app.env = omit(app.env, [...runtimeEnvironmentKeys]);
      }
    }
    prepared.set(`${key}.json`, Buffer.from(JSON.stringify(data)));
  }
  prepared.set(`${StorageKey.ENCRYPTION_KEY}.json`, Buffer.from(JSON.stringify(metadata)));
  options.signal?.throwIfAborted();
  const root = getWorkspacesDir();
  await assertLinkFreeFileParent(getDataDir(), path.join(root, 'probe'));
  const rootIdentity = await fs.lstat(root, { bigint: true });
  const staging = await createUnfinishedFolder(root, TRANSFER_PREFIX);
  const stageIdentity = await fs.lstat(staging, { bigint: true });
  let published = false;
  try {
    for (const subtree of WORKSPACE_SUBTREES) await fs.mkdir(path.join(staging, subtree), { mode: 0o700 });
    await atomicWriteWithoutLinks(staging, path.join(staging, WORKSPACE_METADATA_FILE), Buffer.from(newWorkspaceMetadata(name, wanted)), { mode: 0o600 });
    for (const [file, bytes] of prepared) {
      options.signal?.throwIfAborted();
      await atomicWriteWithoutLinks(staging, path.join(staging, 'db', file), bytes, { mode: 0o600 });
      const actual = await readPlainFile(path.join(staging, 'db', file), { ownerOnly: true });
      try { if (!actual.equals(bytes)) throw new RecipientTransferError(); } finally { actual.fill(0); }
      await options.checkpoint?.('file_written');
    }
    return await withWorkspaceNamespaceMutation(async () => {
      options.signal?.throwIfAborted();
      await assertLinkFreeFileParent(getDataDir(), path.join(root, 'probe'));
      const currentRoot = await fs.lstat(root, { bigint: true });
      const currentStage = await fs.lstat(staging, { bigint: true });
      if (currentRoot.dev !== rootIdentity.dev || currentRoot.ino !== rootIdentity.ino
          || currentStage.dev !== stageIdentity.dev || currentStage.ino !== stageIdentity.ino || currentStage.isSymbolicLink()) throw new RecipientTransferError();
      await options.checkpoint?.('before_publish');
      if ((await fs.readdir(root)).some(entry => entry.toLowerCase() === name.toLowerCase())) throw new RecipientTransferError('name-taken');
      options.signal?.throwIfAborted();
      await options.beforePublish?.(name);
      await fs.rename(staging, getWorkspaceDir(name));
      published = true;
      if (process.platform !== 'win32') {
        const parent = await fs.open(root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const opened = await parent.stat({ bigint: true });
          if (!opened.isDirectory() || opened.dev !== rootIdentity.dev || opened.ino !== rootIdentity.ino
              || opened.mode !== rootIdentity.mode || opened.uid !== rootIdentity.uid || opened.gid !== rootIdentity.gid) throw new RecipientTransferError();
          await assertLinkFreeFileParent(getDataDir(), path.join(root, 'probe'));
          const current = await fs.lstat(root, { bigint: true });
          if (current.isSymbolicLink() || current.dev !== opened.dev || current.ino !== opened.ino) throw new RecipientTransferError();
          await parent.sync();
        } finally { await parent.close(); }
      }
      return { workspace: name, leftOutApps };
    });
  } finally {
    for (const bytes of prepared.values()) bytes.fill(0);
    if (!published) {
      const current = await fs.lstat(staging, { bigint: true }).catch(() => undefined);
      if (current && current.isDirectory() && !current.isSymbolicLink() && current.dev === stageIdentity.dev && current.ino === stageIdentity.ino
          && path.dirname(staging) === root && path.basename(staging).startsWith(`${TRANSFER_PREFIX}-`)) {
        // Generated staging path is contained beneath the verified workspace root.
        await fs.rm(staging, { recursive: true, force: true });
      }
    }
  }
}
