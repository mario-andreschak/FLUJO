import { assertUnlocked } from '@/utils/encryption/lockGate';
import { NextRequest, NextResponse } from 'next/server';
import { clearItem, inItemTurn, loadItem, saveItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import { createLogger } from '@/utils/logger';
import { v4 as uuidv4 } from 'uuid';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { mcpFolderAccessOf } from '@/shared/config/mcpFolderAccess';
import { mergeChanges } from '@/shared/utils/mergeChanges';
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
];

const isPageKey = (key: unknown): key is StorageKey => PAGE_KEYS.includes(key);

/** The saved settings; undefined when they cannot be read, so a damaged file stays repairable by saving over it. */
async function savedSettings(): Promise<{ value: unknown } | undefined> {
  return loadItem<unknown>(StorageKey.SPEECH_SETTINGS, null).then(value => ({ value }), () => undefined);
}

/**
 * Saves the settings of a page. With `base`, the settings the page started from, only what it changed is saved and
 * what others saved meanwhile stays. The answer is what is saved now, or why this person may not change it.
 */
async function saveSettings(value: unknown, base: unknown): Promise<{ saved: unknown } | { refused: Response }> {
  const outcome = await inItemTurn(StorageKey.SPEECH_SETTINGS, async (save) => {
    const before = await savedSettings();
    const next = base && before ? mergeChanges(base, value, before.value ?? base) : value;
    const refused = await settingsChangeRefused(before, next);
    if (refused) return { refused };
    await save(next);
    return { saved: next, folderAccessChanged: !before || mcpFolderAccessOf(before.value) !== mcpFolderAccessOf(next) };
  });
  if ('refused' in outcome) return outcome;
  if (outcome.folderAccessChanged) {
    // Connected servers ask for their folders again (Settings → Folders apps may use).
    try {
      const { mcpService } = await import('@/backend/services/mcp');
      mcpService.notifyAllRootsChanged();
    } catch (error) {
      log.warn('Saved, but could not tell tool servers that folder access changed', error);
    }
  }
  return outcome;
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
    const { key, value, base } = jsonBody.value;
    log.debug(`Request body [${requestId}]`, { key });

    if (!isPageKey(key)) {
      log.error(`Invalid storage key: ${key} [${requestId}]`);
      return NextResponse.json({ error: 'Invalid storage key' }, { status: 400 });
    }

    log.debug(`Saving item with key: ${key} [${requestId}]`);
    if (key === StorageKey.SPEECH_SETTINGS) {
      const outcome = await saveSettings(value, base);
      return 'refused' in outcome ? outcome.refused : NextResponse.json({ success: true, value: outcome.saved });
    }
    await saveItem(key, value);
    log.info(`Successfully saved item with key: ${key} [${requestId}]`);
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
