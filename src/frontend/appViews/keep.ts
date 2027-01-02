import { workspaceSessionKey } from '@/frontend/utils/workspaceSelection';
import { makeBox } from './boxes';
import { isSide } from './sides';
import { appViews, type AppView, type AppViews } from './views';

type Kept = Omit<AppView, 'shown' | 'working' | 'waits' | 'failure' | 'news' | 'hasNews' | 'isLarge' | 'isResting' | 'lookedAt' | 'modes' | 'cameByItself' | 'heldBy'>;

const KEPT = 'flujo-open-views';

const keep = ({ id, serverName, uri, name, number, title, beganIn, chatId, told, ask, spot, window, result, since }: AppView): Kept =>
  ({ id, serverName, uri, name, number, title, beganIn, chatId, told, ask, spot, window, result, since });

function read(): { views: Kept[]; sides: AppViews['sides'] } | undefined {
  try {
    return JSON.parse(window.sessionStorage.getItem(workspaceSessionKey(KEPT)) ?? 'null') ?? undefined;
  } catch {
    return undefined;
  }
}

function write({ views, sides }: AppViews): void {
  const kept = views.filter(({ spot }) => isSide(spot) || spot === 'window');
  const chats = new Set(kept.map(({ chatId }) => chatId));
  const text = JSON.stringify({ views: kept.map(keep), sides: Object.fromEntries(Object.entries(sides).filter(([chat]) => chats.has(chat))) });
  try {
    const key = workspaceSessionKey(KEPT);
    if (window.sessionStorage.getItem(key) !== text) window.sessionStorage.setItem(key, text);
  } catch {
    return;
  }
}

/** A reload of the page ends no view around a chat and none in a window. Each stands where it stood, and begins again with what it showed. */
export function keepOverReload(): () => void {
  const kept = read();
  if (kept) {
    const open = new Set(appViews.getState().views.map(({ id }) => id));
    const before = kept.views.filter(({ id }) => !open.has(id));
    for (const { id } of before) makeBox(id);
    appViews.setState(({ views, sides }) => ({
      views: [...before.map(view => ({ ...view, waits: (view.result ?? view.ask) !== undefined, isResting: true, lookedAt: 0 })), ...views],
      sides: { ...kept.sides, ...sides },
    }));
  }
  return appViews.subscribe(write);
}
