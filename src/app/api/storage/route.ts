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

/**
 * What FLUJO's own page keeps here. Everything else holds secrets or the state of a part of FLUJO, and is read and
 * saved only by its own route.
 */
const PAGE_KEYS: readonly unknown[] = [
  StorageKey.THEME,
  StorageKey.LIVING_WORLD_ENABLED,
  StorageKey.SPEECH_SETTINGS,
  StorageKey.CURRENT_CONVERSATION_ID,
  StorageKey.LAST_PICKED_FLOW_ID,
];

const isPageKey = (key: unknown): key is StorageKey => PAGE_KEYS.includes(key);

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

  if (!isPageKey(key)) {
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
    const value = await loadItem(key, fallback);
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

    if (!isPageKey(key)) {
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
    await saveItem(key, value, settingsSave ? () => compared ??= compareSettings() : undefined);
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

  if (!isPageKey(key)) {
    log.error(`Invalid storage key: ${key} [${requestId}]`);
    return NextResponse.json({ error: 'Invalid storage key' }, { status: 400 });
  }

  try {
    const refused = key === StorageKey.SPEECH_SETTINGS ? await settingsChangeRefused(await savedSettings(), null) : null;
    if (refused) return refused;
    log.debug(`Clearing item with key: ${key} [${requestId}]`);
    await clearItem(key);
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
