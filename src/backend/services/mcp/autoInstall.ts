/**
 * SEP-1024 install-consent IO layer (issue #98).
 *
 * The pure policy (settings shape, consent decision, audit-entry builder) lives
 * in `@/utils/mcp/autoInstallConsent`; this module is only its backend IO:
 *   - load/save the `mcpAutoInstall` settings blob through the storage chokepoint,
 *   - append install decisions to the audit log: db/mcp-install-audit.json holds
 *     the newest records, db/mcp-install-audit.pages the older ones, packed.
 *
 * The audit log is the SEP-1024 accountability guarantee: on EVERY install path
 * (trusted or not, resolve-only or actually installed), a record of the exact
 * command + args + required env NAMES + verification status is written BEFORE any
 * spawn. It never contains secret values.
 */
import path from 'node:path';
import { saveItem, loadItem } from '@/utils/storage/backend';
import { packEntries } from '@/utils/storage/packedPages';
import { StorageKey } from '@/shared/types/storage';
import { createLogger } from '@/utils/logger';
import {
  McpAutoInstallSettings,
  DEFAULT_MCP_AUTO_INSTALL_SETTINGS,
  normalizeAutoInstallSettings,
  InstallAuditEntry,
} from '@/utils/mcp/autoInstallConsent';
import { bindToCurrentWorkspace, getCurrentWorkspace, getWorkspaceDataDir } from '@/utils/workspace';

const log = createLogger('backend/services/mcp/autoInstall');

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export async function loadAutoInstallSettings(): Promise<McpAutoInstallSettings> {
  try {
    const raw = await loadItem<Partial<McpAutoInstallSettings>>(
      StorageKey.MCP_AUTO_INSTALL_SETTINGS,
      DEFAULT_MCP_AUTO_INSTALL_SETTINGS
    );
    return normalizeAutoInstallSettings(raw);
  } catch (error) {
    // A missing/corrupt settings file must fall back to the SAFE defaults
    // (require consent) rather than fail-open.
    log.warn('Failed to load mcpAutoInstall settings; using safe defaults', error);
    return { ...DEFAULT_MCP_AUTO_INSTALL_SETTINGS };
  }
}

export async function saveAutoInstallSettings(settings: McpAutoInstallSettings): Promise<void> {
  await saveItem(StorageKey.MCP_AUTO_INSTALL_SETTINGS, normalizeAutoInstallSettings(settings));
}

// ---------------------------------------------------------------------------
// Audit log (oldest first)
// ---------------------------------------------------------------------------

const AUDIT_KEY = 'mcp-install-audit' as StorageKey;
const AUDIT_RECORDS_PER_PAGE = 300;
const auditPagesDir = () => path.join(getWorkspaceDataDir(), 'db', 'mcp-install-audit.pages');
const auditIdOf = (entry: InstallAuditEntry) => JSON.stringify(entry);

// Append is a read-modify-write, so serialize appends behind a single chain
// (saveItem already serializes same-key WRITES, but not the read+write pair).
const appendChains = new Map<string, Promise<unknown>>();

export async function loadInstallAudit(): Promise<InstallAuditEntry[]> {
  try {
    return await loadItem<InstallAuditEntry[]>(AUDIT_KEY, []);
  } catch (error) {
    log.error('Failed to load MCP install audit log', error);
    return [];
  }
}

/**
 * Append an audit entry. Best-effort by design: a failure to persist the audit
 * log is logged loudly but never thrown, so it cannot itself block/break an
 * install decision (the caller has already decided; the record is accountability).
 */
export async function appendInstallAudit(entry: InstallAuditEntry): Promise<void> {
  const workspace = getCurrentWorkspace();
  const append = bindToCurrentWorkspace(async () => {
    const records = await loadInstallAudit();
    records.push(entry);
    await saveItem(AUDIT_KEY, records);
    if (records.length < 2 * AUDIT_RECORDS_PER_PAGE) return;
    await packEntries(auditPagesDir(), records.slice(0, AUDIT_RECORDS_PER_PAGE), auditIdOf);
    await saveItem(AUDIT_KEY, records.slice(AUDIT_RECORDS_PER_PAGE));
  });
  const run = (appendChains.get(workspace) ?? Promise.resolve())
    .catch(() => { /* prior append's error already logged */ })
    .then(append)
    .catch((error) => {
      log.error('Failed to append MCP install audit entry', error);
    });
  appendChains.set(workspace, run);
  try {
    await run;
  } finally {
    if (appendChains.get(workspace) === run) appendChains.delete(workspace);
  }
}
