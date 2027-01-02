import { createStore } from 'zustand/vanilla';
import { readUiPreference, writeUiPreference } from '@/frontend/hooks/useUiPreference';
import { serverNow } from '@/frontend/services/serverClock';
import {
  appViews, changeView, closeView, isSameApp, moveView, SIDES, viewOf,
  type AppView, type AppViews, type Side, type SideOfChat, type ViewSpot,
} from './views';

export const isSide = (spot: ViewSpot): spot is Side => (SIDES as readonly ViewSpot[]).includes(spot);

const LIKED = 'flujo-ui:views';

/** What this person likes on this device. */
interface Liked {
  /** How wide, or how high, the views of a side are. */
  sizes: Record<Side, number>;
  /** Where the last one was put. */
  side: Side;
  /** How large a new window is. */
  window: { width: number; height: number };
  /** Apps whose views stay in the talk, because the person brought one back or closed it. */
  inTalk: readonly string[];
  /** The views somebody opened, the last one first. */
  opened: readonly string[];
}

const usual: Liked = { sizes: { left: 420, right: 480, top: 300, bottom: 300 }, side: 'right', window: { width: 560, height: 440 }, inTalk: [], opened: [] };

export const liked = createStore<Liked>(() => {
  const saved = readUiPreference<Partial<Liked>>(LIKED, {});
  return { ...usual, ...saved, sizes: { ...usual.sizes, ...saved.sizes } };
});

const like = (change: Partial<Liked>) => {
  liked.setState(change);
  writeUiPreference(LIKED, liked.getState());
};

export const setSize = (side: Side, size: number): void => like({ sizes: { ...liked.getState().sizes, [side]: Math.round(size) } });

export const likeWindow = (window: Liked['window']): void => like({ window });

export const appOf = ({ serverName, uri }: Pick<AppView, 'serverName' | 'uri'>) => `${serverName} ${uri}`;

/** Only the last ones stand on top where a view is chosen. */
const REMEMBERED = 12;

export const wasOpened = (view: Pick<AppView, 'serverName' | 'uri'>): void =>
  like({ opened: [appOf(view), ...liked.getState().opened.filter(app => app !== appOf(view))].slice(0, REMEMBERED) });

/** Whether the views of this app go beside the chat by themselves, when they know that place. */
function likesBeside(view: Pick<AppView, 'serverName' | 'uri'>, likes: boolean): void {
  const others = liked.getState().inTalk.filter(app => app !== appOf(view));
  like({ inTalk: likes ? others : [...others, appOf(view)] });
}

/** The tabs of one side of a chat, in their order. */
export const tabsOf = (views: readonly AppView[], chatId: string | undefined, side: Side): AppView[] =>
  views.filter(view => view.spot === side && view.chatId === chatId);

/** The ones that stand where this one stands. */
export const neighboursOf = (views: readonly AppView[], { spot, chatId }: AppView): AppView[] =>
  views.filter(view => view.spot === spot && (!isSide(spot) || view.chatId === chatId));

export const inFront = (tabs: readonly AppView[], side: SideOfChat | undefined): AppView | undefined =>
  tabs.find(({ id }) => id === side?.active) ?? tabs.at(-1);

export function changeSide(chatId: string, side: Side, change: Partial<SideOfChat>): void {
  appViews.setState(({ sides }: AppViews) => {
    const ofChat = sides[chatId] ?? {};
    return { sides: { ...sides, [chatId]: { ...ofChat, [side]: { usedAt: 0, ...ofChat[side], ...change } } } };
  });
}

/** What a phone shows one at a time: the views around the chat on this page, and the ones in windows. */
export const viewsOnPhone = ({ views, chatOnPage }: Pick<AppViews, 'views' | 'chatOnPage'>): AppView[] => [
  ...(chatOnPage === undefined ? [] : SIDES.flatMap(side => tabsOf(views, chatOnPage, side))),
  ...views.filter(({ spot }) => spot === 'window'),
];

export const lastLookedAt = (views: readonly AppView[]): AppView | undefined =>
  views.toSorted((left, right) => right.lookedAt - left.lookedAt)[0];

/** No view has the whole screen of the phone any more. */
export const foldOnPhone = (): void => appViews.setState({ onPhone: undefined });

/** Brings the view to the front of its side and opens the side. */
export function showOnSide(id: string): void {
  const view = viewOf(id);
  if (view?.chatId !== undefined && isSide(view.spot)) {
    changeSide(view.chatId, view.spot, { active: id, isFolded: false, usedAt: Date.now() });
    appViews.setState({ onPhone: id });
  }
}

/** Puts a view beside a chat. `quietly`: nobody asked for it, so it does not push away what the person looks at. */
export async function putBeside(id: string, { side = liked.getState().side, chatId = viewOf(id)?.chatId, quietly = false }: {
  side?: Side;
  chatId?: string;
  quietly?: boolean;
} = {}): Promise<void> {
  const view = viewOf(id);
  if (!view || chatId === undefined) return;
  const { views, sides } = appViews.getState();
  const isPushing = !quietly || tabsOf(views, chatId, side).length === 0;
  if (isPushing) changeSide(chatId, side, { active: id, usedAt: Date.now(), ...(quietly ? {} : { isFolded: false }) });
  else changeSide(chatId, side, { active: inFront(tabsOf(views, chatId, side), sides[chatId]?.[side])?.id });
  if (!quietly) {
    like({ side });
    likesBeside(view, true);
    appViews.setState({ onPhone: id });
  }
  await moveView(id, {
    spot: side,
    chatId,
    ...(isSide(view.spot) && view.chatId === chatId || quietly ? {} : { since: serverNow() }),
    ...(isPushing ? {} : { hasNews: true }),
  });
}

/** Back into the card of its message. */
export async function putInTalk(id: string): Promise<void> {
  const view = viewOf(id);
  if (!view?.result) return;
  likesBeside(view, false);
  await moveView(id, { spot: 'talk', chatId: view.result.chatId, news: undefined });
}

/** The person closes it, so the next one of this app does not come beside the chat by itself. A phone shows the view before it. */
export async function closeByHand(id: string): Promise<void> {
  const view = viewOf(id);
  if (view && isSide(view.spot)) likesBeside(view, false);
  const all = appViews.getState();
  if (all.onPhone === id) appViews.setState({ onPhone: lastLookedAt(viewsOnPhone(all).filter(other => other.id !== id))?.id });
  await closeView(id);
}

/** An app that knows the place beside something goes there with what it brings, unless the person wants it in the talk. */
export function settleByItself(id: string): void {
  const view = viewOf(id);
  const { side, inTalk } = liked.getState();
  if (!view?.cameByItself || view.spot !== 'talk' || !view.modes?.includes('pip') || inTalk.includes(appOf(view))) return;
  if (view.chatId !== undefined && appViews.getState().sides[view.chatId]?.[side]?.isFolded) return;
  void putBeside(id, { quietly: true });
}

/** In front of `before`, or behind all others. */
export function putInOrder(id: string, before?: string): void {
  appViews.setState(({ views }) => {
    const moved = views.find(view => view.id === id);
    if (!moved || id === before) return {};
    const others = views.filter(view => view !== moved);
    const at = before === undefined ? others.length : others.findIndex(view => view.id === before);
    return { views: others.toSpliced(at, 0, moved) };
  });
}

/** One place further to the front or to the back among the ones it stands with. */
export function shift(id: string, by: -1 | 1): void {
  const view = viewOf(id);
  if (!view) return;
  const group = neighboursOf(appViews.getState().views, view);
  const at = group.indexOf(view);
  const other = group[at + by];
  if (!other) return;
  if (by < 0) putInOrder(id, other.id);
  else putInOrder(other.id, id);
}

/** The first message made this chat out of the page for a new one. What stood beside it stays there. */
export function chatBecame(before: string, chatId: string): void {
  appViews.setState(({ views, sides }) => {
    const { [before]: ofBefore, ...others } = sides;
    return {
      views: views.map(view => view.chatId === before ? { ...view, chatId } : view),
      sides: ofBefore ? { ...others, [chatId]: ofBefore } : sides,
    };
  });
}

/** A newer result of its app came into the chat of this view. */
export function takeNewer(id: string, newer: Pick<AppView, 'shown' | 'result' | 'since'>, isPersonInIt: boolean): void {
  if (isPersonInIt) changeView(id, { news: newer });
  else changeView(id, { ...newer, news: undefined, hasNews: !appViews.getState().seen.has(id) });
}

export const isBesideItsChat = (view: AppView, chatId: string, app: Pick<AppView, 'serverName' | 'uri'>): boolean =>
  view.chatId === chatId && isSide(view.spot) && isSameApp(view, app);
