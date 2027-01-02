import { NEW_CHAT, type ChatStore } from '@/frontend/chat/store';
import { lookForTile, NEW_TILE, onDashboard } from './dashboard';
import { foldOnPhone, isSide, putBeside, putInOrder, showOnSide } from './sides';
import { appViews, changeView, closeView, isSameApp, moveView, openView, viewOf, type AppView } from './views';

type Ears = Pick<ChatStore, 'setAppContext'>;
type Chats = Ears & Pick<ChatStore, 'sendBeside'>;
type WithUndo = Ears & Pick<ChatStore, 'offerUndo'>;

/** What stands there is no matter of one chat. */
const staysWithoutChat = ({ spot }: AppView): boolean => spot === 'window' || spot === 'dashboard';

/** Ends the question which chat gets a view. What its app wanted to say is said, or never was. */
export function endGiving(isSaid = false): void {
  const { giving } = appViews.getState();
  appViews.setState({ giving: undefined });
  giving?.says.forEach(({ done }) => done(isSaid));
}

/** Asks the person which chat gets this view. */
export function askForChat(id: string, isBeside = false): void {
  endGiving();
  appViews.setState({ giving: { id, isBeside, says: [] } });
}

/** An app without a chat says something. The person reads it and chooses who hears it. Says whether somebody did. */
export const askWhoHears = (id: string, text: string): Promise<boolean> => new Promise(done => {
  if (appViews.getState().giving?.id !== id) askForChat(id);
  const giving = appViews.getState().giving!;
  appViews.setState({ giving: { ...giving, says: [...giving.says, { text, done }] } });
});

/** The words of an app go to this chat. In a new one they are its first message. */
export function say({ sendBeside }: Pick<Chats, 'sendBeside'>, chatId: string, text: string): void {
  if (chatId !== NEW_CHAT) sendBeside(chatId, { text, when: 'now' });
  else appViews.setState(({ firstWords }) => ({ firstWords: firstWords === undefined ? text : `${firstWords}\n\n${text}` }));
}

/** What an app told the AI for the next message is no longer told in the chat before, and is told in this one. */
function takeToldAlong({ setAppContext }: Ears, view: AppView, chatId: string | undefined): void {
  const { told, chatId: before } = view;
  if (!told || before === chatId) return;
  const app = contextOf(view);
  if (before !== undefined) {
    const other = appViews.getState().views.find(one => one.id !== view.id && one.chatId === before && one.told && isSameApp(one, view));
    setAppContext(before, app, other?.told ?? {});
  }
  if (chatId !== undefined) setAppContext(chatId, app, told);
}

/** What the AI of a chat knows from an app is kept by this name. */
export const contextOf = ({ serverName, uri }: Pick<AppView, 'serverName' | 'uri'>): string => `${serverName}::${uri}`;

/**
 * This chat gets the view the person was asked about, with everything its app says from now on. In a window and on the dashboard it stays where
 * it is, and everywhere else it stands beside its chat, on the side where it stood.
 */
export function give(chats: Chats, chatId: string): void {
  const { giving } = appViews.getState();
  const view = giving && viewOf(giving.id);
  if (!view) return endGiving();
  takeToldAlong(chats, view, chatId);
  changeView(view.id, { news: undefined });
  if (!giving.isBeside && staysWithoutChat(view)) changeView(view.id, { chatId });
  else void putBeside(view.id, { side: isSide(view.spot) ? view.spot : undefined, chatId });
  giving.says.forEach(({ text }) => say(chats, chatId, text));
  if (giving.says.length) appViews.setState({ onPhone: undefined });
  return endGiving(true);
}

/** The view belongs to no chat any more, and goes on where it is or on the dashboard. */
export async function takeOut(chats: WithUndo, id: string, name: string): Promise<void> {
  const view = viewOf(id);
  if (!view) return;
  takeToldAlong(chats, view, undefined);
  if (staysWithoutChat(view)) changeView(id, { chatId: undefined });
  else await putOnDashboard(chats, id, name, { chatId: undefined });
}

/** A view that stands there goes on as a tile. `name` is what the person knows it by. */
export async function putOnDashboard(chats: WithUndo, id: string, name: string, change: Pick<Partial<AppView>, 'chatId'> = {}): Promise<void> {
  const before = viewOf(id);
  if (!before) return;
  const { onPhone, dashboard } = appViews.getState();
  if (onPhone === id) foldOnPhone();
  await moveView(id, { spot: 'dashboard', tile: before.tile ?? NEW_TILE, news: undefined, ...change });
  lookForTile(id);
  if (!dashboard.isOpen) chats.offerUndo({ says: ({ t }) => t('views.dashboard.isOn', { view: name }), undo: () => putBack(chats, before) });
}

/** As it was before it went to the dashboard. A page that showed it can open it again. */
async function putBack(ears: Ears, { id, spot, window, chatId }: AppView): Promise<void> {
  const view = viewOf(id);
  if (!view) return undefined;
  if (spot === 'page') return closeView(id);
  takeToldAlong(ears, view, chatId);
  await moveView(id, { spot, window, chatId });
  return showOnSide(id);
}

/** Tiles leave the dashboard, and the person can have them back where they were. */
export function takeOffDashboard({ offerUndo }: Pick<WithUndo, 'offerUndo'>, ids: readonly string[], name: string): void {
  const tiles = onDashboard(appViews.getState().views);
  const closed = tiles.filter(({ id }) => ids.includes(id));
  const behind = tiles[tiles.indexOf(closed.at(-1)!) + 1]?.id;
  for (const { id } of closed) void closeView(id);
  offerUndo({
    says: ({ t, tp }) => closed.length === 1 ? t('views.dashboard.isOff', { view: name }) : tp('views.dashboard.areOff', closed.length),
    undo: () => {
      for (const { shown, ask, result, ...tile } of closed) {
        putInOrder(openView({ ...tile, shown, ask, result, waits: !shown && (ask ?? result) !== undefined, isLarge: false }), behind);
      }
    },
  });
}
