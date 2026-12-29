// What an app was called before, so that whatever still knows it by an earlier name finds it.
import type { Flow } from '@/shared/types/flow';
import { appCalled, type MCPServerConfig } from '@/shared/types/mcp/mcp';
export { appCalled };
import { StorageKey } from '@/shared/types/storage';
import type { StoredTrashItem } from '@/backend/services/trash';
import { agentWithAppNames, appsNamedInAgent } from '@/utils/shared/appNamesInAgent';
import { collectionIndex, rememberedItem } from '@/utils/storage/collectionIndex';
import { freeName } from '@/shared/apiNames';
import { retiringServerConfig } from './retiringServers';

type NamedApp = Pick<MCPServerConfig, 'name' | 'formerNames' | 'nameSince'>;

type FormerName = NonNullable<MCPServerConfig['formerNames']>[number];

/** The earlier names of an app that gets another one now. */
export const formerNamesOf = ({ name, formerNames = [] }: NamedApp, last: Omit<FormerName, 'name'>): FormerName[] =>
  [...formerNames, { name, ...last }];

/** The app once nobody uses those of its former names any more. */
export function withNamesLeft<App extends NamedApp>(app: App, isLeft: (former: FormerName) => boolean): App {
  if (!app.formerNames?.some((former) => former.stillUsed && isLeft(former))) return app;
  return { ...app, formerNames: app.formerNames.map(({ stillUsed, ...former }) => ({ ...former, ...(stillUsed && !isLeft(former) ? { stillUsed } : {}) })) };
}

/** Renames that something saved still has to follow, the oldest first. */
export const namesStillUsed = async (): Promise<{ from: string; to: string; until: number }[]> =>
  (await savedApps())
    .flatMap(({ name: to, formerNames = [] }) => formerNames.filter(({ stillUsed }) => stillUsed).map(({ name: from, until }) => ({ from, to, until })))
    .sort((left, right) => left.until - right.until);

const MOST_LETTERS_OF_AN_ADDRESS = 200;

/** A server stands in web addresses and in the text of agents, as `${tool:server__name}`: what would end or split its name there becomes a dash. */
function addressable(asked: string): string {
  const letters = [...asked.replace(/(?:[/\\{}\p{Cc}\p{Cs}]|_{2,})+/gu, '-')].slice(0, MOST_LETTERS_OF_AN_ADDRESS).join('').trim();
  return /^\.*$/.test(letters) ? 'app' : letters;
}

const freeBeside = (wanted: string, others: readonly Pick<MCPServerConfig, 'name'>[]): string => {
  const taken = new Set(others.map(config => config.name.toLowerCase()));
  return freeName(wanted, candidate => taken.has(candidate.toLowerCase()));
};

/** Agents and other programs address a server by `name`, so that one stays unique while people name servers as they like. */
export function freeNames(asked: string, others: readonly Pick<MCPServerConfig, 'name'>[]): Pick<MCPServerConfig, 'name' | 'givenName'> {
  const name = freeBeside(addressable(asked), others);
  return { name, givenName: name === asked ? undefined : asked };
}

/** An app that comes back. Another one that has its name by now keeps it; this one then gets another, and what means it by its old name finds it. */
export function withFreeName<App extends MCPServerConfig>(app: App, others: readonly MCPServerConfig[]): App {
  const name = freeBeside(app.name, others);
  const givenName = app.givenName ?? (name === app.name ? undefined : app.name);
  const inItsPlace = others.find((other) => other.name === app.name);
  return {
    ...app, name, ...(givenName ? { givenName } : {}),
    ...(name === app.name ? {} : { formerNames: formerNamesOf(app, { until: (inItsPlace && namedAt(inItsPlace)) || Date.now() }) }),
  };
}

const savedApps = async (): Promise<NamedApp[]> =>
  Object.entries(await rememberedItem<Record<string, Omit<NamedApp, 'name'>>>(StorageKey.MCP_SERVERS, {}))
    .map(([name, { formerNames, nameSince }]) => ({ name, formerNames, nameSince }));

const deletedApps = collectionIndex(StorageKey.TRASH, (item: StoredTrashItem<MCPServerConfig> | null): NamedApp | undefined => {
  if (item?.kind !== 'mcp-server') return undefined;
  const { name, formerNames, nameSince } = item.payload;
  return { name, formerNames, nameSince };
});

/** The app that was called `name` at that time and is called something else now. */
export function renamedSince(apps: readonly NamedApp[], name: string, at: number): string | undefined {
  return apps
    .flatMap(({ name: now, formerNames = [] }) => formerNames.filter((former) => former.name === name && former.until >= at).map(({ until }) => ({ now, until })))
    .sort((left, right) => left.until - right.until)[0]?.now;
}

/** A window shows a new name only some moments after the app got it. */
const SHOWN_LATER_MS = 10_000;

/** What the app is called now that a person still sees as `name`: it got another one since they asked, or just before. */
export const nameNowOf = (apps: readonly NamedApp[], name: string, askedAt: number): string | undefined =>
  renamedSince(apps, name, askedAt) ?? (apps.some((app) => app.name === name) ? name : renamedSince(apps, name, askedAt - SHOWN_LATER_MS));

/** When an app got the name it has, as far as FLUJO knows. */
export const namedAt = ({ formerNames, nameSince = 0 }: NamedApp): number => Math.max(nameSince, formerNames?.at(-1)?.until ?? 0);

/** The last time an app got a name, also one that is deleted by now. */
export const namesChangedAt = async (): Promise<number> =>
  [...await savedApps(), ...(await deletedApps.checked()).values()].reduce((last, app) => Math.max(last, namedAt(app)), 0);

const hadItsName = (app: NamedApp, at: number): boolean => namedAt(app) <= at;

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

/** An agent from that time, with the names its apps have now. */
export const agentAsNow = async (agent: Flow, at: number): Promise<Flow> =>
  agentWithAppNames(agent, await currentAppNames(appsNamedInAgent(agent), at));

/** Work that runs while an app is renamed still calls it by its old name; this is the app it means. */
export async function currentServerName(asked: string): Promise<string> {
  return retiringServerConfig(asked) ? asked : appCalled(await savedApps(), asked)?.name ?? asked;
}
