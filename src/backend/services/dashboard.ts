// The views of apps that each person keeps on the dashboard of a workspace.
import isPlainObject from 'lodash/isPlainObject';
import mapValues from 'lodash/mapValues';
import { computerSignInHolder } from '@/backend/services/accounts/access';
import { loadAccountsState } from '@/backend/services/accounts/store';
import { personAtWork } from '@/backend/services/approvals/permissions';
import type { Dashboard, DashboardChange, DashboardTile } from '@/shared/types/dashboard';
import { StorageKey } from '@/shared/types/storage';
import { createLogger } from '@/utils/logger';
import { DamagedFileError, inItemTurn, loadItem } from '@/utils/storage/backend';

const log = createLogger('backend/services/dashboard');

/** By person. */
type Stored = Readonly<Record<string, DashboardTile[]>>;

const BEFORE_SIGN_IN = 'workspace-owner';

const load = () => loadItem<Stored>(StorageKey.DASHBOARDS, {}).catch((error: unknown): Stored => {
  if (!(error instanceof DamagedFileError)) throw error;
  log.error('The dashboards are damaged. A copy is kept, and everybody begins with an empty one', error);
  return {};
});

/** What was on the dashboard before people signed in belongs to the one who turned the sign-in on. */
async function tilesOf({ [BEFORE_SIGN_IN]: earlier, ...people }: Stored, person: string): Promise<DashboardTile[]> {
  if (person === BEFORE_SIGN_IN) return earlier ?? [];
  const own = people[person];
  if (own || !earlier) return own ?? [];
  const { accounts } = await loadAccountsState();
  return accounts && computerSignInHolder(accounts)?.id === person ? earlier : [];
}

/** The dashboard of the person who asks. */
export async function readDashboard(): Promise<Dashboard> {
  return { tiles: await tilesOf(await load(), personAtWork()) };
}

export function withChange(tiles: readonly DashboardTile[], { added = [], changed = [], removed = [], order }: DashboardChange): DashboardTile[] {
  const gone = new Set(removed);
  const news = new Map([...added, ...changed].map(tile => [tile.id, tile]));
  const known = new Set(tiles.map(({ id }) => id));
  const all = [...tiles.map(tile => news.get(tile.id) ?? tile), ...added.filter(({ id }) => !known.has(id))].filter(({ id }) => !gone.has(id));
  if (!order) return all;
  const places = new Map(order.map((id, place) => [id, place]));
  const placeOf = ({ id }: DashboardTile) => places.get(id) ?? order.length;
  return all.toSorted((left, right) => placeOf(left) - placeOf(right));
}

/** Says how the dashboard of this person is now. */
export function changeDashboard(change: DashboardChange): Promise<Dashboard> {
  const person = personAtWork();
  return inItemTurn(StorageKey.DASHBOARDS, async save => {
    const stored = await load();
    const tiles = withChange(await tilesOf(stored, person), change);
    await save({ ...stored, [person]: tiles } satisfies Stored);
    return { tiles };
  });
}

export const renameAppOnDashboards = (from: string, to: string): Promise<void> => inItemTurn(StorageKey.DASHBOARDS, async save => {
  const stored = await load();
  if (!Object.values(stored).flat().some(({ serverName }) => serverName === from)) return;
  await save(mapValues(stored, tiles => tiles.map(tile => tile.serverName === from ? { ...tile, serverName: to } : tile)) satisfies Stored);
});

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isSize = (value: unknown): value is number => Number.isInteger(value) && (value as number) > 0;
const textIn = <Key extends string>(from: Record<string, unknown>, ...keys: Key[]): Partial<Record<Key, string>> =>
  Object.fromEntries(keys.filter(key => isText(from[key])).map(key => [key, from[key]])) as Partial<Record<Key, string>>;

/** Only what belongs to a tile, or nothing when it is none. */
function tileIn(value: unknown): DashboardTile | undefined {
  if (!isPlainObject(value)) return undefined;
  const from = value as Record<string, unknown>;
  const { id, serverName, uri, number, width, height } = from;
  const ask = from.ask as Partial<NonNullable<DashboardTile['ask']>> | undefined;
  const result = from.result as Partial<NonNullable<DashboardTile['result']>> | undefined;
  if (!isText(id) || !isText(serverName) || !isText(uri) || !isSize(number) || !isSize(width) || !isSize(height)) return undefined;
  return {
    id, serverName, uri, number, width, height,
    ...textIn(from, 'name', 'title', 'beganIn', 'chatId'),
    ...(isText(ask?.toolName) && isPlainObject(ask.args) ? { ask: { toolName: ask.toolName, args: ask.args! } } : {}),
    ...(isText(result?.chatId) && isText(result.messageId) ? { result: { chatId: result.chatId, messageId: result.messageId } } : {}),
  };
}

const listIn = <Item>(value: unknown, itemIn: (item: unknown) => Item | undefined): Item[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const items = value.map(itemIn);
  return items.every(item => item !== undefined) ? items as Item[] : undefined;
};
const idIn = (value: unknown) => isText(value) ? value : undefined;

/** The change a request asks for, or nothing when something in it is none. */
export function changeIn(body: Record<string, unknown>): DashboardChange | undefined {
  const change: Record<string, unknown> = {
    added: listIn(body.added, tileIn), changed: listIn(body.changed, tileIn), removed: listIn(body.removed, idIn), order: listIn(body.order, idIn),
  };
  return Object.keys(change).every(key => body[key] === undefined || change[key] !== undefined) ? change : undefined;
}
