import { NEW_CHAT, type ChatStore } from '@/frontend/chat/store';
import { isSide, putBeside } from './sides';
import { appViews, changeView, isSameApp, moveView, viewOf, type AppView } from './views';
import { newWindow } from './windowPlace';

type Ears = Pick<ChatStore, 'setAppContext'>;
type Chats = Ears & Pick<ChatStore, 'sendBeside'>;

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
  if (view.spot === 'window' && !giving.isBeside) changeView(view.id, { chatId });
  else void putBeside(view.id, { side: isSide(view.spot) ? view.spot : undefined, chatId });
  giving.says.forEach(({ text }) => say(chats, chatId, text));
  if (giving.says.length) appViews.setState({ onPhone: undefined });
  return endGiving(true);
}

/** The view belongs to no chat any more, and goes on. */
export async function takeOut(ears: Ears, id: string): Promise<void> {
  const view = viewOf(id);
  if (!view) return;
  takeToldAlong(ears, view, undefined);
  if (view.spot === 'window') changeView(id, { chatId: undefined });
  else await moveView(id, { spot: 'window', window: newWindow(), chatId: undefined, news: undefined });
}
