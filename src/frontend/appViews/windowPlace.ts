import { v4 as uuid } from 'uuid';
import { constrainFloatingRect } from './pulling';
import { liked, likeWindow, wasOpened } from './sides';
import { appViews, changeView, isSameApp, moveView, openView, viewOf, type NewView, type WindowOfView } from './views';

/** A window folded to its title is only this high. */
export const TITLE = 40;
export const LEAST = { width: 300, height: 200 };

/** The message box stands at the bottom. Only somebody who pulls a window there covers it. */
const ROOM_FOR_MESSAGE = 170;

const room = () => ({ width: window.innerWidth, height: window.innerHeight });

/** The whole window stays in sight, so that every edge of it can be reached. */
export function inSight(at: WindowOfView, { width, height } = room()): WindowOfView {
  const within = { width, height: at.isAboveBox ? height - ROOM_FOR_MESSAGE : height };
  return {
    ...at,
    ...(at.isFolded
      ? { ...constrainFloatingRect({ ...at, height: TITLE }, within, { ...LEAST, height: TITLE }), height: at.height }
      : constrainFloatingRect(at, within, LEAST)),
  };
}

const highest = () => appViews.getState().views.reduce((level, view) => Math.max(level, view.window?.level ?? 0), 0);

/** Another one opens a little further down, so that no window hides the title of the one before. */
export function newWindow(at?: { x: number; y: number }): WindowOfView {
  const { width, height: wished } = liked.getState().window;
  const step = (appViews.getState().views.filter(({ spot }) => spot === 'window').length % 8) * 32;
  const corner = at ? { x: at.x - width / 2, y: at.y - TITLE / 2 } : { x: window.innerWidth - width - 32 - step, y: 72 + step };
  const height = at ? wished : Math.min(wished, window.innerHeight - corner.y - ROOM_FOR_MESSAGE);
  return inSight({ ...corner, width, height, level: highest() + 1, isAboveBox: true });
}

export function placeWindow(id: string, change: Partial<WindowOfView>): void {
  const at = viewOf(id)?.window;
  if (!at) return;
  const isPut = change.x !== undefined || change.width !== undefined;
  const placed = inSight({ ...at, ...change, ...(isPut ? { isAboveBox: false } : {}) });
  const bottom = placed.y + (placed.isFolded ? TITLE : placed.height);
  changeView(id, { window: isPut ? { ...placed, isAboveBox: bottom <= window.innerHeight - ROOM_FOR_MESSAGE } : placed });
  if (change.width !== undefined) likeWindow({ width: placed.width, height: placed.height });
}

/** In front of the other windows. */
export function raise(id: string): void {
  if ((viewOf(id)?.window?.level ?? Infinity) < highest()) placeWindow(id, { level: highest() + 1 });
}

/** Brings a window to the front, and open. */
export function showWindow(id: string): void {
  raise(id);
  placeWindow(id, { isFolded: false });
  appViews.setState({ onPhone: id });
}

/** Above every page, with the middle of its title at `at`. */
export async function putInWindow(id: string, at?: { x: number; y: number }): Promise<void> {
  await moveView(id, { spot: 'window', window: newWindow(at), news: undefined });
  appViews.setState({ onPhone: id });
}

/** A view of an app above every page. One that is open there comes to the front, with the tool that was chosen for it. */
export function openInWindow({ toolName, ...app }: Pick<NewView, 'serverName' | 'uri' | 'name'> & { toolName?: string }): void {
  wasOpened(app);
  const shown = toolName === undefined ? undefined : { callId: uuid(), toolName };
  const open = appViews.getState().views.find(view => view.spot === 'window' && isSameApp(view, app));
  if (!open) return appViews.setState({ onPhone: openView({ ...app, spot: 'window', window: newWindow(), shown }) });
  if (shown && open.shown?.toolName !== toolName) changeView(open.id, { shown, result: undefined });
  return showWindow(open.id);
}
