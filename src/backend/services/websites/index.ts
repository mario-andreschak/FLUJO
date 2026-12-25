// Which other websites may use the AI and agent addresses of this FLUJO, and which ones asked last.
import { loadAccountsState } from '@/backend/services/accounts/store';
import { isOwnerPolicyConfigured } from '@/backend/services/security/ownerAccess';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { StorageKey } from '@/shared/types/storage';
import { NAMELESS_WEBSITE, type TurnedAwayWebsite, type WebsitesAnswer } from '@/shared/types/websites';
import { createLogger } from '@/utils/logger';
import { loadItem, runInWriteChain, saveItem } from '@/utils/storage/backend';
import { fileErrorCode } from '@/utils/transientFileRetry';
import { DEFAULT_WORKSPACE, runWithWorkspace } from '@/utils/workspace';
import { tellChangeEverywhere } from '@/utils/workspaceChanges';

const log = createLogger('backend/services/websites');

/** The list shows who asked last. A website that falls out stands there again when it asks again. */
const SHOWN = 20;

// Next bundles this module more than once; all copies share one memory.
const shared = globalThis as typeof globalThis & { __flujoTurnedAwayWebsites?: Map<string, number> };
const turnedAway = shared.__flujoTurnedAwayWebsites ??= new Map();

/** The choice belongs to the computer, so it lives in the default workspace whatever workspace the person is in. */
async function load(): Promise<string[]> {
  const saved = await runWithWorkspace(DEFAULT_WORKSPACE, () => loadItem<unknown>(StorageKey.WEBSITES, []));
  return Array.isArray(saved) ? saved.filter((website) => typeof website === 'string') : [];
}

const allowed = (): Promise<string[]> => load().catch((error) => {
  log.error('The allowed websites cannot be read; until then no other website is let in', error);
  return [];
});

const change = (next: (now: string[]) => string[]): Promise<void> => runInWriteChain('websites', async () => {
  const now = await load().catch((error) => {
    // A file that is only locked still holds what was allowed; a damaged one is written anew.
    if (fileErrorCode(error)) throw error;
    return [];
  });
  await runWithWorkspace(DEFAULT_WORKSPACE, () => saveItem(StorageKey.WEBSITES, next(now)));
});

/** A website as browsers name it: `https://example.com`, with the port when it has one of its own. */
const NAME = /^(?:file:\/\/|[a-z][a-z\d+.-]*:\/\/[^\s/?#@*]+)$/;

/** Everything the list shows can be allowed, except what is no website of its own. */
export const canBeAllowed = (website: unknown): website is string =>
  typeof website === 'string' && website !== NAMELESS_WEBSITE && (NAME.test(website) || turnedAway.has(website));

export async function isWebsiteAllowed(website: string): Promise<boolean> {
  return (await allowed()).includes(website);
}

/** Whether whoever uses this FLUJO has to show a key or sign in. */
export async function areKeysInUse(): Promise<boolean> {
  return isWorkerMode() || isOwnerPolicyConfigured() || (await loadAccountsState()).mode !== 'off';
}

export function noteTurnedAway(website: string): void {
  const isNew = !turnedAway.delete(website);
  turnedAway.set(website, Date.now());
  if (turnedAway.size > SHOWN) turnedAway.delete(turnedAway.keys().next().value!);
  if (isNew) tellChangeEverywhere('websites');
}

export async function readWebsites(): Promise<WebsitesAnswer> {
  const list = await allowed();
  return {
    allowed: list,
    turnedAway: [...turnedAway]
      .map(([website, at]): TurnedAwayWebsite => ({ website, at }))
      .filter(({ website }) => !list.includes(website))
      .reverse(),
    needsKey: await areKeysInUse(),
  };
}

export async function allowWebsite(website: string): Promise<WebsitesAnswer> {
  await change((now) => [...now.filter((other) => other !== website), website]);
  tellChangeEverywhere('websites');
  return readWebsites();
}

export async function takeWebsiteBack(website: string): Promise<WebsitesAnswer> {
  await change((now) => now.filter((other) => other !== website));
  tellChangeEverywhere('websites');
  return readWebsites();
}
