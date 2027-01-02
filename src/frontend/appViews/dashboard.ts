import { mayWorkLater } from '@/frontend/services/personas/unsavedValues';
import { request } from '@/frontend/utils/request';
import type { Dashboard, DashboardChange, DashboardTile } from '@/shared/types/dashboard';
import { makeBox } from './boxes';
import { appViews, changeView, closeView, viewOf, type AppView, type DashboardHere, type TileSize } from './views';

const ADDRESS = '/api/dashboard';

/** Half of a window of usual width, and as high as most apps need. */
export const NEW_TILE: TileSize = { width: 2, height: 4 };

export const onDashboard = (views: readonly AppView[]): AppView[] => views.filter(({ spot }) => spot === 'dashboard');

const note = (news: Partial<DashboardHere>): void => appViews.setState(({ dashboard }) => ({ dashboard: { ...dashboard, ...news } }));

/** From now on this window knows what is on the dashboard, and the server what changes here. */
export const wantDashboard = (): void => { if (!appViews.getState().dashboard.isWanted) note({ isWanted: true }); };

/** Its page is open until the returned function is called. */
export function openDashboard(): () => void {
  note({ isWanted: true, isOpen: true });
  return () => note({ isOpen: false });
}

/** The dashboard comes to where this tile is, now or when it is opened. */
export const lookForTile = (sought: string | undefined): void => note({ isWanted: true, sought });

export const tileOf = ({ id, serverName, uri, name, number, title, beganIn, chatId, ask, result, tile = NEW_TILE }: AppView): DashboardTile =>
  ({ id, serverName, uri, name, number, title, beganIn, chatId, ask, result, width: tile.width, height: tile.height });

const textOf = ({ id, serverName, uri, name, number, title, beganIn, chatId, ask, result, width, height }: DashboardTile): string =>
  JSON.stringify([id, serverName, uri, name, number, title, beganIn, chatId, ask?.toolName, ask?.args, result?.chatId, result?.messageId, width, height]);

const isSame = (one: DashboardTile | undefined, other: DashboardTile | undefined): boolean =>
  one !== undefined && other !== undefined && textOf(one) === textOf(other);

const idsOf = (tiles: readonly { id: string }[]): string[] => tiles.map(({ id }) => id);

const areSame = (ids: readonly string[], others: readonly string[]): boolean => ids.length === others.length && ids.every((id, at) => id === others[at]);

/** What has to be said so that `known` becomes `wanted`. Nothing when they are the same. */
export function differenceOf(known: readonly DashboardTile[], wanted: readonly DashboardTile[]): DashboardChange | undefined {
  const before = new Map(known.map(tile => [tile.id, tile]));
  const now = new Set(idsOf(wanted));
  const added = wanted.filter(({ id }) => !before.has(id));
  const changed = wanted.filter(tile => before.has(tile.id) && !isSame(before.get(tile.id), tile));
  const removed = idsOf(known).filter(id => !now.has(id));
  const order = idsOf(wanted);
  const isInOrder = areSame(order, [...idsOf(known).filter(id => now.has(id)), ...idsOf(added)]);
  if (!added.length && !changed.length && !removed.length && isInOrder) return undefined;
  return {
    ...(added.length ? { added } : {}), ...(changed.length ? { changed } : {}), ...(removed.length ? { removed } : {}), ...(isInOrder ? {} : { order }),
  };
}

/**
 * Keeps the dashboard of this window and the one of the server the same, also while others change it. What the person did
 * here and the server does not know yet counts more than what it says.
 */
export function keepDashboard(): { read: () => Promise<boolean>; save: () => Promise<boolean> } {
  let known: readonly DashboardTile[] = [];
  let changesSent = 0;
  let isSaving = false;
  let earlier: Promise<unknown> = Promise.resolve();
  /** Taken off elsewhere. Their apps may still put away their work. */
  const leaving = new Set<string>();
  const here = () => onDashboard(appViews.getState().views).filter(({ id }) => !leaving.has(id)).map(tileOf);

  /** `base`: what was the same here and there when the server was asked. */
  function take({ tiles }: Dashboard, base: readonly DashboardTile[]): void {
    const agreed = new Map(base.map(tile => [tile.id, tile]));
    const there = new Map(tiles.map(tile => [tile.id, tile]));
    const mine = here();
    known = tiles;
    for (const tile of mine) {
      const now = there.get(tile.id);
      if (!agreed.has(tile.id) || !isSame(agreed.get(tile.id), tile)) continue;
      if (!now) {
        leaving.add(tile.id);
        void closeView(tile.id).finally(() => leaving.delete(tile.id));
      } else if (!isSame(now, tile)) {
        const { width, height, ...others } = now;
        changeView(tile.id, { ...others, tile: { width, height } });
      }
    }
    const added = tiles.filter(({ id }) => !agreed.has(id) && !viewOf(id));
    for (const { id } of added) makeBox(id);
    const isOrderMine = differenceOf(base, mine)?.order !== undefined;
    const places = new Map(idsOf(tiles).map((id, place) => [id, place]));
    const placeOf = ({ id }: AppView) => places.get(id) ?? tiles.length;
    appViews.setState(({ views }) => {
      const all = [...views, ...added.map(({ width, height, ...tile }): AppView => ({
        ...tile, spot: 'dashboard', tile: { width, height }, waits: (tile.ask ?? tile.result) !== undefined, isResting: true, lookedAt: 0,
      }))];
      if (isOrderMine) return { views: all };
      const inOrder = onDashboard(all).toSorted((left, right) => placeOf(left) - placeOf(right));
      return { views: all.map(view => view.spot === 'dashboard' ? inOrder.shift()! : view) };
    });
    note({ isRead: true, notRead: undefined });
  }

  async function saveNow(): Promise<boolean> {
    const wanted = here();
    const change = differenceOf(known, wanted);
    if (!change) return true;
    isSaving = true;
    changesSent += 1;
    try {
      const answer = await request<Dashboard>(ADDRESS, 'PATCH', change);
      take(answer, wanted);
      note({ notSaved: undefined });
      return true;
    } catch (cause) {
      note({ notSaved: cause });
      return !mayWorkLater(cause);
    } finally {
      isSaving = false;
    }
  }

  return {
    /** An answer from before a change is an old one, so it is asked for again. */
    async read() {
      const sent = changesSent;
      try {
        const answer = await request<Dashboard>(ADDRESS);
        if (isSaving || changesSent !== sent) return false;
        take(answer, known);
        return true;
      } catch (cause) {
        note({ notRead: cause });
        return !mayWorkLater(cause);
      }
    },
    save() {
      const saved = earlier.then(saveNow);
      earlier = saved;
      return saved;
    },
  };
}
