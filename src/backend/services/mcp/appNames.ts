// What an app was called before, so that whatever still knows it by an earlier name finds it.
import type { MCPServerConfig } from '@/shared/types/mcp';
import { StorageKey } from '@/shared/types/storage';
import type { StoredTrashItem } from '@/backend/services/trash';
import { collectionIndex, rememberedItem } from '@/utils/storage/collectionIndex';
import { retiringServerConfig } from './retiringServers';

type NamedApp = Pick<MCPServerConfig, 'name' | 'formerNames' | 'nameSince'>;

/** The earlier names of an app that gets another one now. */
export const formerNamesOf = ({ name, formerNames = [] }: NamedApp, until = Date.now()): NonNullable<MCPServerConfig['formerNames']> =>
  [...formerNames, { name, until }];

const savedApps = async (): Promise<NamedApp[]> =>
  Object.entries(await rememberedItem<Record<string, Omit<NamedApp, 'name'>>>(StorageKey.MCP_SERVERS, {}))
    .map(([name, { formerNames, nameSince }]) => ({ name, formerNames, nameSince }));

const deletedApps = collectionIndex(StorageKey.TRASH, (item: StoredTrashItem<MCPServerConfig> | null): NamedApp | undefined => {
  if (item?.kind !== 'mcp-server') return undefined;
  const { name, formerNames, nameSince } = item.payload;
  return { name, formerNames, nameSince };
});

/** The app that was called `name` at that time and is called something else now. */
function renamedSince(apps: readonly NamedApp[], name: string, at: number): string | undefined {
  return apps
    .flatMap(({ name: now, formerNames = [] }) => formerNames.filter((former) => former.name === name && former.until >= at).map(({ until }) => ({ now, until })))
    .sort((left, right) => left.until - right.until)[0]?.now;
}

const hadItsName = ({ formerNames, nameSince = 0 }: NamedApp, at: number): boolean => Math.max(nameSince, formerNames?.at(-1)?.until ?? 0) <= at;

/**
 * What apps are called now that had these names `at` that time, also after several renames and after they were deleted.
 * Only names that changed are in the answer. An app that took over the name later is another app.
 */
export async function currentAppNames(names: Iterable<string>, at: number): Promise<Map<string, string>> {
  const saved = await savedApps();
  const changed = new Map<string, string>();
  for (const name of new Set(names)) {
    let now = renamedSince(saved, name, at);
    if (!now && !saved.some((app) => app.name === name && hadItsName(app, at))) now = renamedSince([...(await deletedApps.checked()).values()], name, at);
    if (now && now !== name) changed.set(name, now);
  }
  return changed;
}

/** The same names as they are now. */
export async function appNamesAsNow(names: readonly string[], at: number): Promise<string[]> {
  const changed = await currentAppNames(names, at);
  return names.map((name) => changed.get(name) ?? name);
}

/** Work that runs while an app is renamed still calls it by its old name; this is the app it means. */
export async function currentServerName(asked: string): Promise<string> {
  const saved = await savedApps();
  if (retiringServerConfig(asked) || saved.some(({ name }) => name === asked)) return asked;
  return saved
    .flatMap(({ name: now, formerNames = [] }) => formerNames.filter(({ name }) => name === asked).map(({ until }) => ({ now, until })))
    .sort((left, right) => right.until - left.until)[0]?.now ?? asked;
}
