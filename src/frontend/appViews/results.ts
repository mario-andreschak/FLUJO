import { textOf } from '@/frontend/chat/talk/messageContent';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { isBesideItsChat } from './sides';
import { appViews, changeView, openView, type AppView, type NewView } from './views';

/** What the step of a result knows beside the result itself. */
interface OfStep {
  toolName?: string;
  arguments?: string;
  appShownAs?: string;
}

/** The view a result asks for, when it is one of an app. */
export function viewOfResult(chatId: string, message: FlujoChatMessage, step?: OfStep): Omit<NewView, 'spot'> | undefined {
  const { ui, content, id: messageId } = message;
  if (!ui) return undefined;
  return {
    serverName: ui.serverName,
    uri: ui.uri,
    name: step?.appShownAs,
    beganIn: chatId,
    chatId,
    result: { chatId, messageId },
    since: message.timestamp,
    shown: {
      callId: messageId,
      toolName: ui.toolName ?? step?.toolName,
      args: ui.toolArgs ?? step?.arguments,
      content: typeof content === 'string' ? content : textOf(message),
      ownerScope: ui.toolOwnerScope,
      isError: ui.isError,
      cancelledReason: ui.cancelledReason,
    },
  };
}

export const isOfMessage = ({ result }: Pick<AppView, 'result'>, chatId: string, messageId: string): boolean =>
  result?.chatId === chatId && result.messageId === messageId;

/** Opens the view of a result in its card. */
export const openInTalk = (view: Omit<NewView, 'spot'>): string => openView({ ...view, spot: 'talk' });

/** A view the person closed does not come back by itself. */
const openedByThemselves = new Set<string>();

/**
 * A result came into its card, in the place of the one `before`. The view that is open there shows it. Without one it opens
 * when it may, unless the same app stands beside the chat already.
 */
export function arriveInCard(chatId: string, view: Omit<NewView, 'spot'>, { before, opens }: { before: string; opens: boolean }): void {
  const { views } = appViews.getState();
  const messageId = view.result!.messageId;
  if (views.some(one => isOfMessage(one, chatId, messageId))) return;
  const here = views.find(one => one.spot === 'talk' && isOfMessage(one, chatId, before));
  if (here) return changeView(here.id, { shown: view.shown, result: view.result, since: view.since });
  if (views.some(one => isBesideItsChat(one, chatId, view))) return;
  if (!opens || openedByThemselves.has(messageId)) return;
  openedByThemselves.add(messageId);
  openInTalk({ ...view, cameByItself: true });
}
