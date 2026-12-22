import { assertUnlocked } from '@/utils/encryption/lockGate';
import { NextRequest, NextResponse } from 'next/server';
import { saveItem, loadItem, clearItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import { createLogger } from '@/utils/logger';
import { v4 as uuidv4 } from 'uuid';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { mcpFolderAccessOf } from '@/shared/config/mcpFolderAccess';
import { createDefaultSettings } from '@/shared/config/defaultSettings';
import { workspaceAdminStepRefused } from '@/backend/services/accounts/workspaceAdminStep';
import { readJsonBody } from '@/utils/http/jsonBody';

const log = createLogger('app/api/storage/route');

// These files are authoritative state machines, not generic preferences. Raw
// replacement would bypass scheduler target validation, Persona admission,
// run-history invariants, approval lifecycle checks, and Persona conversation
// ownership. They are accessible only through their dedicated typed
// services/routes (or the preflighted backup/restore workflow).
const RESERVED_INTERNAL_KEYS = new Set<StorageKey>([
  StorageKey.ENCRYPTION_KEY,
  StorageKey.GLOBAL_ENV_VARS,
  StorageKey.MODELS,
  StorageKey.MCP_SERVERS,
  StorageKey.REGISTRY_ACCOUNT,
  StorageKey.FLOWS,
  StorageKey.PLANNED_EXECUTIONS,
  StorageKey.PENDING_APPROVALS,
  StorageKey.HUMAN_TASKS,
  StorageKey.PACKAGE_INSTALLS,
  StorageKey.CHAT_HISTORY,
  StorageKey.PERSONA_RUNTIME_RETENTION_STATE,
  StorageKey.PERSONA_RUNTIME_RETENTION_SET_ASIDE,
  // The fleet address and its tokens: a raw write could point the tokens at another server (#1817).
  StorageKey.FACTORY_FLEETS,
  // Clearing it would bring back a subscription model the person deleted (#1740).
  StorageKey.SUBSCRIPTION_AUTO_SETUP,
]);

const EDITOR_PREFERENCE_KEYS = new Set<StorageKey>([
  StorageKey.CURRENT_CONVERSATION_ID,
  StorageKey.SELECTED_FLOW_ID,
  StorageKey.LAST_PICKED_FLOW_ID,
  StorageKey.THEME,
  StorageKey.THEME_STYLE,
  StorageKey.LIVING_WORLD_ENABLED,
  StorageKey.AVATAR_WORLD,
]);

function isUntouchedDefaultSettings(value: unknown): boolean {
  try {
    return JSON.stringify(value) === JSON.stringify(createDefaultSettings());
  } catch {
    return false;
  }
}

function isGenericStorageKey(key: string | null | undefined): key is StorageKey {
  return Boolean(
    key
    && Object.values(StorageKey).includes(key as StorageKey)
    && !RESERVED_INTERNAL_KEYS.has(key as StorageKey),
  );
}

async function GET_handler(request: NextRequest) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  const requestId = uuidv4();
  log.info(`Handling GET request [RequestID: ${requestId}]`);
  
  const searchParams = request.nextUrl.searchParams;
  const key = searchParams.get('key');
  const defaultValue = searchParams.get('defaultValue');
  
  log.debug(`Request parameters [${requestId}]`, { key, defaultValue });

  if (!isGenericStorageKey(key)) {
    log.error(`Invalid storage key: ${key} [${requestId}]`);
    return NextResponse.json({ error: 'Invalid storage key' }, { status: 400 });
  }

  let parsedDefault: unknown = null;
  if (defaultValue !== null && defaultValue !== '') {
    try {
      parsedDefault = JSON.parse(defaultValue);
    } catch {
      log.warn(`Invalid defaultValue JSON for key: ${key} [${requestId}]`);
      return NextResponse.json({ error: 'Invalid defaultValue JSON' }, { status: 400 });
    }
  }

  try {
    log.debug(`Loading item with key: ${key} [${requestId}]`);
    const value = await loadItem(key as StorageKey, parsedDefault);
    log.info(`Successfully loaded item with key: ${key} [${requestId}]`);
    return NextResponse.json({ value });
  } catch (error) {
    log.error(`Failed to load data [${requestId}]`, error);
    return NextResponse.json({ error: 'Failed to load data' }, { status: 500 });
  }
}

async function POST_handler(request: NextRequest) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  const requestId = uuidv4();
  log.info(`Handling POST request [RequestID: ${requestId}]`);
  
  try {
    const jsonBody = await readJsonBody(request);
    if (!jsonBody.ok) return jsonBody.response;
    if (!jsonBody.value || typeof jsonBody.value !== 'object' || Array.isArray(jsonBody.value)) {
      return NextResponse.json({ error: 'Request body must be a JSON object' }, { status: 400 });
    }
    const { key, value } = jsonBody.value as { key?: string; value?: unknown };
    log.debug(`Request body [${requestId}]`, { key });

    if (!isGenericStorageKey(key)) {
      log.error(`Invalid storage key: ${key} [${requestId}]`);
      return NextResponse.json({ error: 'Invalid storage key' }, { status: 400 });
    }

    const settingsSave = key === StorageKey.SPEECH_SETTINGS;
    // A damaged settings file must stay repairable by saving over it.
    const existingSettings = settingsSave
      ? await loadItem(key, null).catch(() => undefined)
      : undefined;
    const isInitialDefaultSeed = settingsSave && existingSettings === null && isUntouchedDefaultSettings(value);
    if (!EDITOR_PREFERENCE_KEYS.has(key) && !isInitialDefaultSeed) {
      const refused = await workspaceAdminStepRefused();
      if (refused) return refused;
    }
    const folderAccessBefore = settingsSave && existingSettings !== undefined
      ? mcpFolderAccessOf(existingSettings)
      : undefined;
    log.debug(`Saving item with key: ${key} [${requestId}]`);
    await saveItem(key as StorageKey, value);
    log.info(`Successfully saved item with key: ${key} [${requestId}]`);
    if (settingsSave && folderAccessBefore !== mcpFolderAccessOf(value)) {
      // Connected servers ask for their folders again (Settings → Folder access).
      try {
        const { mcpService } = await import('@/backend/services/mcp');
        mcpService.notifyAllRootsChanged();
      } catch (error) {
        log.warn(`Saved, but could not tell tool servers that folder access changed [${requestId}]`, error);
      }
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    log.error(`Failed to save data [${requestId}]`, error);
    return NextResponse.json({ error: 'Failed to save data' }, { status: 500 });
  }
}

async function DELETE_handler(request: NextRequest) {
  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  const requestId = uuidv4();
  log.info(`Handling DELETE request [RequestID: ${requestId}]`);
  
  const searchParams = request.nextUrl.searchParams;
  const key = searchParams.get('key');
  
  log.debug(`Request parameters [${requestId}]`, { key });

  if (!isGenericStorageKey(key)) {
    log.error(`Invalid storage key: ${key} [${requestId}]`);
    return NextResponse.json({ error: 'Invalid storage key' }, { status: 400 });
  }

  if (!EDITOR_PREFERENCE_KEYS.has(key)) {
    const refused = await workspaceAdminStepRefused();
    if (refused) return refused;
  }

  try {
    log.debug(`Clearing item with key: ${key} [${requestId}]`);
    await clearItem(key as StorageKey);
    log.info(`Successfully cleared item with key: ${key} [${requestId}]`);
    return NextResponse.json({ success: true });
  } catch (error) {
    log.error(`Failed to clear data [${requestId}]`, error);
    return NextResponse.json({ error: 'Failed to clear data' }, { status: 500 });
  }
}



// Workspaces (#406): generic storage reads/writes target the selected
// workspace's db/ directory.
export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
