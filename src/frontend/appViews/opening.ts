import { NEW_CHAT } from '@/frontend/chat/store';
import { serverNow } from '@/frontend/services/serverClock';
import type { MCPToolResponse } from '@/shared/types/mcp';
import { ask, hasFields, needsWords, usualTool } from './asking';
import { lookForTile, NEW_TILE } from './dashboard';
import { liked, showOnSide, wasOpened } from './sides';
import { appViews, openView, type AppView, type Ask, type Goal, type NewView, type OfferedView } from './views';
import { newWindow } from './windowPlace';

/** On the dashboard when that is the page, beside the chat on this page, and above every other page. */
function goalHere(): Goal {
  const { chatOnPage, dashboard } = appViews.getState();
  if (dashboard.isOpen) return { spot: 'dashboard' };
  return chatOnPage === undefined ? { spot: 'window' } : { spot: 'beside', chatId: chatOnPage };
}

/** The person chooses among the views of all apps. */
export const chooseView = (goal: Goal = goalHere()): void => appViews.setState({ choosing: goal });

export const endChoosing = (): void => appViews.setState({ choosing: undefined, filling: undefined });

function openAt(goal: Goal, view: Omit<NewView, 'spot'>): string {
  if (goal.spot === 'window') {
    const id = openView({ ...view, spot: 'window', window: newWindow() });
    appViews.setState({ onPhone: id });
    return id;
  }
  if (goal.spot === 'dashboard') {
    const id = openView({ ...view, spot: 'dashboard', tile: NEW_TILE });
    lookForTile(id);
    return id;
  }
  const { chatId, side = liked.getState().side } = goal;
  const id = openView({ ...view, spot: side, chatId, beganIn: chatId === NEW_CHAT ? undefined : chatId, since: serverNow() });
  showOnSide(id);
  return id;
}

/** Opens a view there, with the answer of a tool if there is one that shows something. Without the words it needs, they are asked for first. */
export function openOffered(offered: OfferedView, goal: Goal, tool: MCPToolResponse | undefined = usualTool(offered.tools), args?: Ask['args']): void {
  if (tool && !args && needsWords(tool)) return appViews.setState({ choosing: undefined, filling: { view: offered, offered, goal, tool } });
  const { serverName, uri, name } = offered;
  wasOpened(offered);
  endChoosing();
  const id = openAt(goal, { serverName, uri, name, waits: tool !== undefined });
  if (tool) void ask(id, tool, args);
}

/** Opens it with nothing in it. */
export function openEmpty({ serverName, uri, name }: OfferedView, goal: Goal): void {
  wasOpened({ serverName, uri });
  endChoosing();
  openAt(goal, { serverName, uri, name });
}

/** A tool of an open view begins. What it can be told stands there with what was said the last time. */
export function startTool({ id, serverName, name, ask: last }: AppView, tool: MCPToolResponse): void {
  if (!hasFields(tool)) return void ask(id, tool);
  appViews.setState({ filling: { view: { serverName, name: name ?? serverName }, id, tool, args: last?.toolName === tool.name ? last.args : undefined } });
}
