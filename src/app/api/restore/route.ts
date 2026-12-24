import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { NextRequest, NextResponse } from 'next/server';
import path from 'path';
import JSZip from 'jszip';
import {
  assertSafeCollectionId,
  loadItem,
  saveItem,
} from '@/utils/storage/backend';
import type { SharedState } from '@/backend/execution/flow/types';
import { unmarkConversationDeleted } from '@/backend/execution/flow/cancellation';
import { hasRegisteredRun } from '@/backend/execution/flow/cancellationCoordinator';
import { loadConversationFileMetadata, restoreConversationFile } from '@/backend/execution/flow/conversationFiles';
import { refreshConversationInIndex } from '@/backend/execution/flow/conversationIndex';
import { isPersonaConversationSnapshot } from '@/backend/execution/flow/personaConversationOwnership';
import { flowService } from '@/backend/services/flow';
import { ensureDefaultFlujoAgent } from '@/backend/services/flow/defaultAgent';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { StorageKey } from '@/shared/types/storage';
import type { Flow } from '@/shared/types/flow';
import type { RestoreSelectionResult } from '@/shared/types/backup';
import { createLogger } from '@/utils/logger';
import { getWorkspaceDataDir } from '@/utils/workspace';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { v4 as uuidv4 } from 'uuid';
import { restoreFolderFromZipLinkSafe } from '@/backend/services/workspace/backupRestoreFs';
import { mergeRestoredVariables } from '@/backend/services/workspace/backupExport';
import { withModelCatalogEdit } from '@/backend/services/model/catalogAdmission';
import { restoreServerConfigs } from '@/backend/services/mcp/serverConfigRestore';
import { anonymizePersonaConversationState } from '@/backend/services/enduringAgents/personaDeletion';
import { mayStartHostProgram } from '@/backend/services/accounts/hostAccess';

const log = createLogger('app/api/restore/route');

// Workspaces (#406): restore writes into the SELECTED workspace only. A legacy
// (pre-workspace) archive therefore lands in default-workspace by default,
// which is exactly where its data used to live.
const mcpServersDir = () => path.join(getWorkspaceDataDir(), 'mcp-servers');

interface StorageRestorePlan {
  selection: string;
  storageKey: StorageKey;
  archivePath: string;
  data: unknown;
}

interface ConversationRestorePlan {
  conversationId: string;
  conversation: Record<string, unknown>;
}

function storageKeyForSelection(selection: unknown): StorageKey | undefined {
  switch (selection) {
    case 'models': return StorageKey.MODELS;
    case 'mcpServers': return StorageKey.MCP_SERVERS;
    case 'flows': return StorageKey.FLOWS;
    case 'chatHistory': return StorageKey.CHAT_HISTORY;
    case 'settings': return StorageKey.THEME;
    case 'globalEnvVars': return StorageKey.GLOBAL_ENV_VARS;
    case 'encryptionKey': return StorageKey.ENCRYPTION_KEY;
    default: return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function historyEntryId(entry: unknown): string | undefined {
  if (!isRecord(entry)) return undefined;
  return [entry.conversationId, entry.id].find((id): id is string => typeof id === 'string');
}

/**
 * What a file says about an agent with memory has no authority here: a chat it answers comes back to read, and one
 * where somebody else answers by now without it.
 */
function onlyToRead<T>(conversation: T): T {
  const state = conversation as T & SharedState;
  if (!isPersonaConversationSnapshot(conversation) && !state.nextSetup?.fields?.personaTargetId) return conversation;
  anonymizePersonaConversationState(state);
  if (!['completed', 'error', 'capped'].includes(String(state.status))) state.status = 'error';
  return state;
}

/** A Persona's conversation stays as it is; a restored chat with the same id is added beside it. */
async function belongsToPersona(conversationId: string): Promise<boolean> {
  return isPersonaConversationSnapshot(
    await loadConversationFileMetadata<Record<string, unknown>>(conversationId),
  );
}

function isSafeConversationId(id: string): boolean {
  try {
    assertSafeCollectionId(id);
    return true;
  } catch {
    return false;
  }
}

async function historyBesidePersonaConversations(restored: unknown, newIds: Map<string, string>): Promise<unknown> {
  const existing = await loadItem<unknown>(StorageKey.CHAT_HISTORY, null);
  const kept = (Array.isArray(existing) ? existing : [existing]).filter(isPersonaConversationSnapshot);
  const keptIds = new Set(kept.map(historyEntryId));
  const entries = (await Promise.all((Array.isArray(restored) ? restored : [restored]).map(async entry => {
    const id = historyEntryId(entry);
    if (!id || !(keptIds.has(id) || isSafeConversationId(id) && await belongsToPersona(id))) return [entry];
    if (isPersonaConversationSnapshot(entry)) return [];
    return [{ ...entry, [entry.conversationId === id ? 'conversationId' : 'id']: newIds.get(id) ?? uuidv4() }];
  }))).flat();
  return Array.isArray(restored) || kept.length ? [...kept, ...entries] : entries[0];
}

async function POST_handler(request: NextRequest) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const requestId = uuidv4();
  log.info(`Handling restore request [RequestID: ${requestId}]`);
  
  try {
    // Parse the multipart form data
    const formData = await request.formData();
    const file = formData.get('file');
    const selectionsJson = formData.get('selections');
    
    if (!file || typeof file === 'string' || typeof selectionsJson !== 'string' || !selectionsJson) {
      log.error(`Missing file or selections [${requestId}]`);
      return NextResponse.json({ error: 'Missing file or selections' }, { status: 400 });
    }
    
    let requestedSelections: unknown;
    try {
      requestedSelections = JSON.parse(selectionsJson);
    } catch {
      return NextResponse.json({ success: false, error: 'Invalid selections' }, { status: 400 });
    }
    const selections = Array.isArray(requestedSelections)
      ? [...new Set(requestedSelections.filter((selection): selection is string =>
        typeof selection === 'string' && (selection === 'mcpServersFolder' || storageKeyForSelection(selection) !== undefined)))]
      : [];
    log.debug(`Restore selections [${requestId}]:`, selections);
    
    if (!selections || !Array.isArray(selections) || selections.length === 0) {
      log.error(`Invalid selections [${requestId}]:`, selections);
      return NextResponse.json({ error: 'Invalid selections' }, { status: 400 });
    }
    
    // Read the file as an array buffer
    const fileBuffer = await file.arrayBuffer();
    
    // Load the zip file
    log.debug(`Loading zip file [${requestId}]`);
    let zip: JSZip;
    try {
      zip = await JSZip.loadAsync(fileBuffer);
    } catch {
      return NextResponse.json({ success: false, error: 'Invalid backup file' }, { status: 400 });
    }
    
    // Verify backup metadata
    const metadataFile = zip.file('backup-info.json');
    if (!metadataFile) {
      log.error(`Invalid backup file: missing metadata [${requestId}]`);
      return NextResponse.json({ error: 'Invalid backup file: missing metadata' }, { status: 400 });
    }
    
    let metadata: unknown;
    try {
      metadata = JSON.parse(await metadataFile.async('string'));
      if (!isRecord(metadata)) throw new Error('Invalid metadata');
    } catch {
      return NextResponse.json({ success: false, error: 'Invalid backup metadata' }, { status: 400 });
    }
    log.debug(`Backup metadata [${requestId}]:`, metadata);
    const selectionResults: Record<string, RestoreSelectionResult> = Object.fromEntries(
      selections.map(selection => [selection, {
        restored: 0,
        // Partial exports can contain good entries AND omitted records. Keep
        // that evidence even when every surviving entry restores successfully.
        failed: isRecord(metadata) && isRecord(metadata.selectionResults)
          && metadata.selectionResults[selection] === 'failed' ? 1 : 0,
      }]),
    );
    
    // Build a complete, immutable restore plan before the first write. This is
    // the safety transaction boundary.
    const storageRestorePlan: StorageRestorePlan[] = [];
    const storageSelections = selections.filter((selection) => selection !== 'mcpServersFolder');
    for (const selection of storageSelections) {
      const storageKey = storageKeyForSelection(selection);
      if (!storageKey) continue;
      const archivePath = `storage/${storageKey}.json`;
      try {
        const zipFile = zip.file(archivePath);
        if (!zipFile) {
          log.warn(`File not found in backup [${requestId}]:`, archivePath);
          // Older and credential-omitting archives legitimately lack keys.
          continue;
        }
        const data: unknown = JSON.parse(await zipFile.async('string'));
        if (storageKey === StorageKey.CHAT_HISTORY) (Array.isArray(data) ? data : [data]).forEach(onlyToRead);
        if (storageKey === StorageKey.FLOWS && !Array.isArray(data)) {
          throw new Error('Invalid flow collection');
        }
        storageRestorePlan.push({ selection, storageKey, archivePath, data });
      } catch (error) {
        log.error(`Error preflighting restore file [${requestId}]:`, error);
        selectionResults[selection].failed++;
      }
    }

    const conversationRestorePlan: ConversationRestorePlan[] = [];
    const newIds = new Map<string, string>();
    if (selections.includes('chatHistory')) {
      const conversationPrefix = 'storage/conversations/';
      const conversationEntries = Object.keys(zip.files).filter((entryPath) =>
        entryPath.startsWith(conversationPrefix)
        && !zip.files[entryPath].dir
      );
      for (const entryPath of conversationEntries) {
        try {
          const relativePath = entryPath.slice(conversationPrefix.length);
          if (!relativePath.endsWith('.json') || relativePath.includes('/')) {
            log.warn(`Skipped unsafe conversation archive entry [${requestId}]:`, entryPath);
            selectionResults.chatHistory.failed++;
            continue;
          }
          const conversationId = relativePath.slice(0, -'.json'.length);
          assertSafeCollectionId(conversationId);
          const parsed: unknown = JSON.parse(await zip.files[entryPath].async('string'));
          if (!isRecord(parsed) || parsed.conversationId !== conversationId) {
            log.warn(`Skipped conversation with mismatched id [${requestId}]:`, entryPath);
            selectionResults.chatHistory.failed++;
            continue;
          }
          assertSafeCollectionId(parsed.conversationId);
          if (isPersonaConversationSnapshot(parsed) && await belongsToPersona(conversationId)) {
            selectionResults.chatHistory.restored++;
            continue;
          }
          conversationRestorePlan.push({ conversationId, conversation: onlyToRead(parsed) });
        } catch (error) {
          log.error(`Error preflighting conversation [${requestId}] from ${entryPath}:`, error);
          selectionResults.chatHistory.failed++;
        }
      }
      for (const plan of conversationRestorePlan) {
        // Failure to inspect the destination is an authority failure, not a
        // malformed archive entry that may be skipped before other writes.
        // A chat that is being answered keeps going; the restored one is added beside it.
        if (!hasRegisteredRun(plan.conversationId) && !await belongsToPersona(plan.conversationId)) continue;
        const newId = uuidv4();
        newIds.set(plan.conversationId, newId);
        plan.conversationId = newId;
        plan.conversation = { ...plan.conversation, conversationId: plan.conversationId };
      }
    }

    for (const plan of storageRestorePlan) {
      if (plan.storageKey === StorageKey.CHAT_HISTORY) plan.data = await historyBesidePersonaConversations(plan.data, newIds);
    }

    // Persona safety preflight is complete; ordinary tolerant restore semantics
    // begin only after this point.
    let hostAccessNeeded = false;
    for (const { selection, storageKey, archivePath, data } of storageRestorePlan) {
      try {
        if (storageKey === StorageKey.FLOWS) {
          const entries = data as Flow[];
          const flows = entries.filter(isRecord);
          selectionResults[selection].failed += entries.length - flows.length;
          for (const result of await flowService.restoreFlows(flows)) {
            if (result.success) {
              selectionResults[selection].restored++;
            } else {
              selectionResults[selection].failed++;
              log.warn(`Skipped restoring a flow [${requestId}]:`, result.error);
            }
          }
          // A backup from an older release brings back its older built-in Agent. Apply the same
          // upgrade a start applies now, so the restored data does not change at the next restart.
          if (!isWorkerMode()) {
            try {
              await ensureDefaultFlujoAgent();
            } catch (error) {
              log.warn(`Could not upgrade the restored built-in Agent [${requestId}]; the next start does it:`, error);
            }
          }
        } else if (storageKey === StorageKey.MODELS) {
          await withModelCatalogEdit(() => saveItem(storageKey, data));
          selectionResults[selection].restored++;
        } else if (storageKey === StorageKey.MCP_SERVERS) {
          const { keptAsIs } = await restoreServerConfigs(data);
          selectionResults[selection].restored++;
          selectionResults[selection].failed += keptAsIs.length;
          hostAccessNeeded ||= keptAsIs.length > 0;
        } else if (storageKey === StorageKey.GLOBAL_ENV_VARS) {
          await saveItem(storageKey, mergeRestoredVariables(await loadItem(storageKey, {}), data));
          selectionResults[selection].restored++;
        } else {
          await saveItem(storageKey, data);
          selectionResults[selection].restored++;
        }
        log.debug(`Restored file [${requestId}]:`, archivePath);
      } catch (error) {
        selectionResults[selection].failed++;
        log.error(`Error restoring file [${requestId}]:`, error);
      }
    }

    for (const { conversationId, conversation } of conversationRestorePlan) {
      try {
        await restoreConversationFile(conversationId, conversation);
        unmarkConversationDeleted(conversationId);
        await refreshConversationInIndex(conversationId);
        selectionResults.chatHistory.restored++;
        log.debug(`Restored conversation [${requestId}]:`, conversationId);
      } catch (error) {
        selectionResults.chatHistory.failed++;
        log.error(`Error restoring conversation [${requestId}]:`, error);
      }
    }

    // Restore MCP servers folder if selected
    if (selections.includes('mcpServersFolder')) {
      const hasFolder = Object.keys(zip.files).some(entryPath => entryPath.startsWith('mcp-servers/'));
      if (hasFolder && !(await mayStartHostProgram())) {
        selectionResults.mcpServersFolder.failed++;
        hostAccessNeeded = true;
      } else if (hasFolder) {
        try {
          log.debug(`Restoring MCP servers folder [${requestId}]`);
          await restoreFolderFromZipLinkSafe(
            zip,
            'mcp-servers',
            mcpServersDir(),
            getWorkspaceDataDir(),
            (entryPath, reason) => {
              selectionResults.mcpServersFolder.failed++;
              log.warn(`Skipped unsafe MCP restore entry ${entryPath}: ${reason}`);
            },
            { onRestored: () => { selectionResults.mcpServersFolder.restored++; } },
          );
          log.debug(`Restored MCP servers folder [${requestId}]`);
        } catch (error) {
          selectionResults.mcpServersFolder.failed++;
          log.error(`Error restoring MCP servers folder [${requestId}]:`, error);
        }
      }
    }
    const restored = Object.values(selectionResults).reduce((total, result) => total + result.restored, 0);
    const failed = Object.values(selectionResults).reduce((total, result) => total + result.failed, 0);
    const status = failed ? (restored ? 'partial' : 'failed') : (restored ? 'complete' : 'empty');
    log.info(`Restore finished (${status}) [${requestId}]`);
    return NextResponse.json({
      success: status === 'complete', status, selectionResults,
      ...(hostAccessNeeded ? { code: 'HOST_ACCESS_REQUIRED' } : {}),
    }, {
      status: status === 'failed' ? (hostAccessNeeded ? 403 : 500) : status === 'empty' ? 400 : 200,
    });
  } catch (error) {
    log.error(`Error restoring from backup [${requestId}]:`, error);
    return NextResponse.json({ success: false, error: 'Failed to restore from backup' }, { status: 500 });
  }
}

// Workspaces (#406): restores into the selected workspace only; archive entries
// that would escape it or traverse links are refused by backupRestoreFs.
export const POST = withWorkspaceRoute(POST_handler);

