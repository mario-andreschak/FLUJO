import { assertUnlocked } from '@/utils/encryption/lockGate';
import { NextRequest, NextResponse } from 'next/server';
import { saveItem, loadItem, clearItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import { createLogger } from '@/utils/logger';
import { v4 as uuidv4 } from 'uuid';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { mcpFolderAccessOf } from '@/shared/config/mcpFolderAccess';
import { settingsChangeRefused } from '@/backend/services/accounts/settingsReach';
import { readJsonBody } from '@/utils/http/jsonBody';

const log = createLogger('app/api/storage/route');

// These files hold secrets or are authoritative state machines, not generic
// preferences. A raw read would hand out stored keys and passwords, and
// replacing the encryption record would make every stored secret unreadable.
// Raw replacement would also bypass scheduler target validation, Persona
// admission, run-history invariants, approval lifecycle checks, and Persona
// conversation ownership. They are accessible only through their dedicated
// typed services/routes (or the preflighted backup/restore workflow).
const RESERVED_INTERNAL_KEYS = new Set<StorageKey>([
  StorageKey.ENCRYPTION_KEY,
  StorageKey.GLOBAL_ENV_VARS,
  StorageKey.SHARED_VALUE_PLACES,
  StorageKey.A2A_AGENTS,
  StorageKey.MODELS,
  StorageKey.MCP_SERVERS,
  StorageKey.MCP_INTERNAL_OVERRIDES,
  StorageKey.FLOWS,
  StorageKey.REGISTRY_ACCOUNT,
  StorageKey.PLANNED_EXECUTIONS,
  StorageKey.SCHEDULER_STARTS,
  StorageKey.TRASH,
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
  // Their own routes check who may allow the screen, what the administrator set and the shape of the value.
  StorageKey.AGENT_PERMISSIONS,
  StorageKey.TOOL_PERMISSIONS,
  StorageKey.MCP_SKILL_APPROVALS,
  StorageKey.AVATAR_VOICE,
]);

function isGenericStorageKey(key: string | null | undefined): key is StorageKey {
  return Boolean(
    key
    && Object.values(StorageKey).includes(key as StorageKey)
    && !RESERVED_INTERNAL_KEYS.has(key as StorageKey),
  );
}

/** The saved settings; undefined when they cannot be read, so a damaged file stays repairable by saving over it. */
async function savedSettings(): Promise<{ value: unknown } | undefined> {
  return loadItem<unknown>(StorageKey.SPEECH_SETTINGS, null).then(value => ({ value }), () => undefined);
}

class SettingsRefused extends Error {
  constructor(readonly response: Response) { super('Only the owner or an admin may change these settings'); }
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

  let fallback: unknown = null;
  try {
    if (defaultValue) fallback = JSON.parse(defaultValue);
  } catch {
    return NextResponse.json({ error: 'defaultValue is not valid JSON.' }, { status: 400 });
  }

  try {
    log.debug(`Loading item with key: ${key} [${requestId}]`);
    const value = await loadItem(key as StorageKey, fallback);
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
    const { key, value } = jsonBody.value;
    log.debug(`Request body [${requestId}]`, { key });

    if (!isGenericStorageKey(key)) {
      log.error(`Invalid storage key: ${key} [${requestId}]`);
      return NextResponse.json({ error: 'Invalid storage key' }, { status: 400 });
    }

    const settingsSave = key === StorageKey.SPEECH_SETTINGS;
    let settingsBefore: Awaited<ReturnType<typeof savedSettings>>;
    const compareSettings = async () => {
      settingsBefore = await savedSettings();
      const refused = await settingsChangeRefused(settingsBefore, value);
      if (refused) throw new SettingsRefused(refused);
    };
    // Compared in this save's turn, so an earlier save cannot change the access in between.
    let compared: Promise<void> | undefined;
    log.debug(`Saving item with key: ${key} [${requestId}]`);
    await saveItem(key as StorageKey, value, settingsSave ? () => compared ??= compareSettings() : undefined);
    log.info(`Successfully saved item with key: ${key} [${requestId}]`);
    if (settingsSave && (!settingsBefore || mcpFolderAccessOf(settingsBefore.value) !== mcpFolderAccessOf(value))) {
      // Connected servers ask for their folders again (Settings → Folders apps may use).
      try {
        const { mcpService } = await import('@/backend/services/mcp');
        mcpService.notifyAllRootsChanged();
      } catch (error) {
        log.warn(`Saved, but could not tell tool servers that folder access changed [${requestId}]`, error);
      }
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof SettingsRefused) return error.response;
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

  try {
    const refused = key === StorageKey.SPEECH_SETTINGS ? await settingsChangeRefused(await savedSettings(), null) : null;
    if (refused) return refused;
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
