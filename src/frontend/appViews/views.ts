import { v4 as uuid } from 'uuid';
import { createStore } from 'zustand/vanilla';
import type { McpUiDisplayMode } from '@modelcontextprotocol/ext-apps/app-bridge';
import type { McpAppFrameHandle } from '@/frontend/components/Chat/McpAppFrame';
import type { McpDiscoveredApp } from '@/frontend/components/mcp/useMcpAppsDiscovery';
import type { McpAppModelContext } from '@/shared/types/chat';
import type { DashboardTile } from '@/shared/types/dashboard';
import type { MCPToolResponse } from '@/shared/types/mcp';
import { beginAnew, dropBox, goesOnWhenMoved, makeBox } from './boxes';

/** Around the talk of a chat, below its head. */
export const SIDES = ['left', 'right', 'top', 'bottom'] as const;
export type Side = (typeof SIDES)[number];

/** `talk`: in the card of its message. `page`: on the page of its app. `window`: above every page. `dashboard`: a tile there. */
export type ViewSpot = 'talk' | 'page' | 'window' | 'dashboard' | Side;

/** Where the window of a view is, and how large. */
export interface WindowOfView {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Only its title is to be seen. */
  isFolded?: boolean;
  /** The highest is in front. */
  level: number;
  /** It stands above the message box, and stays there when the browser has less room. */
  isAboveBox?: boolean;
}

/** How large a tile of the dashboard is, in columns and rows. */
export type TileSize = Pick<DashboardTile, 'width' | 'height'>;

/** The call of a tool that a view shows. */
export interface ShownCall {
  /** Stands for this call, so that a later one is another one also when everything in it is the same. */
  callId: string;
  toolName?: string;
  args?: string;
  content?: string;
  ownerScope?: string;
  isError?: boolean;
  cancelledReason?: string;
}

/** What a view asked its app for. It only reads, so it may be asked again after a reload, and for something newer. */
export interface Ask {
  toolName: string;
  args: Record<string, unknown>;
}

/** A result of a chat with a view. */
export interface ShownResult {
  shown?: ShownCall;
  /** Where the result stands. It is read again after a reload. */
  result?: { chatId: string; messageId: string };
  /** When it came, by the clock of the server. Only what comes later is newer. */
  since?: number;
}

/** The view of an app. It lives once, wherever it stands. Whose chat it belongs to is a fact about it, not its place. */
export interface AppView extends ShownResult {
  id: string;
  serverName: string;
  uri: string;
  /** What the person knows its app by. */
  name?: string;
  /** Tells it from other open views of its app. */
  number: number;
  /** What it calls itself. */
  title?: string;
  /** The places it says it knows. */
  modes?: readonly McpUiDisplayMode[];
  /** What it began, such as a browser or a terminal, belongs to this chat for good. */
  beganIn?: string;
  /** The chat it talks to. */
  chatId?: string;
  /** What it told the AI for the next message. */
  told?: McpAppModelContext;
  ask?: Ask;
  /** A tool of its app works, and its answer comes into the view. */
  working?: { callId: string; says?: string };
  /** Its page begins with an answer that is not there yet: an app takes only one in its life. */
  waits?: boolean;
  /** Why its app could not do what was asked. */
  failure?: string;
  spot: ViewSpot;
  window?: WindowOfView;
  tile?: TileSize;
  /** The part of a page that opened it. It goes with that part as long as it stands there. */
  heldBy?: string;
  /** It covers the page, without leaving its place. */
  isLarge?: boolean;
  /** Nobody asked for it: it came with an answer. */
  cameByItself?: boolean;
  /** Something newer that waits, because the person is in the view. */
  news?: ShownResult;
  /** It shows something nobody has seen yet. */
  hasNews?: boolean;
  /** It does not run now. It begins when somebody looks at it. */
  isResting: boolean;
  lookedAt: number;
}

export type NewView = Pick<AppView,
  'serverName' | 'uri' | 'name' | 'title' | 'beganIn' | 'chatId' | 'told' | 'ask' | 'spot' | 'window' | 'tile' | 'heldBy' | 'isLarge' | 'cameByItself' | 'waits'
> & ShownResult;

/** How the views of one side of a chat stand. */
export interface SideOfChat {
  /** The tab in front. */
  active?: string;
  isFolded?: boolean;
  /** All of them at once. */
  isSplit?: boolean;
  /** What was used longest ago makes room first. */
  usedAt: number;
}

export type SidesOfChat = Partial<Record<Side, SideOfChat>>;

/** The person is asked which chat gets a view. */
export interface Giving {
  id: string;
  /** It goes beside that chat, wherever it stands now. */
  isBeside: boolean;
  /** What its app wants to say there. `done` tells the app whether somebody heard it. */
  says: readonly { text: string; done: (isSaid: boolean) => void }[];
}

/** Where a view that somebody chooses will stand. Without a side it is the one used last. */
export type Goal = { spot: 'window' } | { spot: 'dashboard' } | { spot: 'beside'; chatId: string; side?: Side };

/** A view that an app brings. */
export type OfferedView = Pick<McpDiscoveredApp, 'serverName' | 'uri' | 'name' | 'tools'>;

/** The person says what a tool needs to know before its answer comes into a view: a new one at `goal`, or the open one `id`. */
export type Filling = { view: Pick<AppView, 'serverName' | 'uri' | 'name'>; tool: MCPToolResponse; args?: Ask['args'] }
  & ({ offered: OfferedView; goal: Goal } | { id: string });

/** What this window knows of the dashboard of the person. */
export interface DashboardHere {
  /** Something in this window needs it, and from then on it is kept up to date. */
  isWanted: boolean;
  /** Its page is open. */
  isOpen: boolean;
  isRead: boolean;
  /** Why it could not be read, or saved, the last time. */
  notRead?: unknown;
  notSaved?: unknown;
  /** The person was led to this tile. */
  sought?: string;
}

export interface AppViews {
  /** In the order of their tabs. */
  views: readonly AppView[];
  /** Closed already, while the app puts away its work. */
  leaving: readonly AppView[];
  /** The ones somebody can see now. */
  seen: ReadonlySet<string>;
  /** By the chat they stand beside. */
  sides: Readonly<Record<string, SidesOfChat>>;
  /** The one that has the whole screen of a phone. */
  onPhone?: string;
  /** The chat on this page. */
  chatOnPage?: string;
  dashboard: DashboardHere;
  giving?: Giving;
  /** The person looks for a view to open. */
  choosing?: Goal;
  filling?: Filling;
  /** What a view said beside the page for a new chat. It is the first message there. */
  firstWords?: string;
}

/** All views of this window, on every page of it. */
export const appViews = createStore<AppViews>(() => ({
  views: [], leaving: [], seen: new Set(), sides: {}, dashboard: { isWanted: false, isOpen: false, isRead: false },
}));

const frames = new Map<string, McpAppFrameHandle>();

/** The running page of a view, for what has to reach it from outside. */
export function holdFrame(id: string, frame: McpAppFrameHandle): () => void {
  frames.set(id, frame);
  return () => { if (frames.get(id) === frame) frames.delete(id); };
}

const stop = (id: string) => frames.get(id)?.stop() ?? Promise.resolve();

export const reloadView = (id: string): void => frames.get(id)?.reload();

export const viewOf = (id: string): AppView | undefined => appViews.getState().views.find(view => view.id === id);

export function changeView(id: string, change: Partial<AppView>): void {
  appViews.setState(({ views }) => ({ views: views.map(view => view.id === id ? { ...view, ...change } : view) }));
}

export function openView(view: NewView): string {
  const id = uuid();
  const taken = new Set(appViews.getState().views.filter(other => isSameApp(other, view)).map(({ number }) => number));
  let number = 1;
  while (taken.has(number)) number += 1;
  makeBox(id);
  appViews.setState(({ views }) => ({ views: [...views, { ...view, id, number, working: undefined, isResting: true, lookedAt: Date.now() }] }));
  return id;
}

/** It is gone at once for the person. The app gets a moment to put away its work, and then nothing of it is left. */
export async function closeView(id: string): Promise<void> {
  const closed = viewOf(id);
  if (!closed) return;
  if (!goesOnWhenMoved()) await stop(id);
  appViews.setState(({ views, leaving, onPhone }) => ({
    views: views.filter(view => view.id !== id),
    leaving: [...leaving, closed],
    onPhone: onPhone === id ? undefined : onPhone,
  }));
  await stop(id);
  appViews.setState(({ leaving }) => ({ leaving: leaving.filter(view => view.id !== id) }));
  dropBox(id);
}

/** It goes on in another place. Where a page cannot move alive, the app puts away its work first and begins again there. */
export async function moveView(id: string, change: Pick<AppView, 'spot'> & Partial<AppView>): Promise<void> {
  if (!goesOnWhenMoved() && viewOf(id)?.spot !== change.spot) {
    await stop(id);
    beginAnew(id);
  }
  changeView(id, { isLarge: false, cameByItself: false, heldBy: undefined, ...change });
}

/** Somebody can see it until the returned function is called. */
export function lookAt(id: string): () => void {
  const look = (isSeen: boolean) => {
    appViews.setState(({ seen }) => {
      const next = new Set(seen);
      if (isSeen) next.add(id);
      else next.delete(id);
      return { seen: next };
    });
    changeView(id, { lookedAt: Date.now(), ...(isSeen ? { isResting: false, hasNews: false } : {}) });
  };
  look(true);
  return () => look(false);
}

/** How many views keep running: sixteen, and more where the browser says it has the room. */
export function viewsKeptRunning(): number {
  const gigabytes = (globalThis.navigator as { deviceMemory?: number } | undefined)?.deviceMemory ?? 0;
  return Math.max(16, gigabytes * 2);
}

/** The ones that rest so that no more than `limit` hold memory, the longest unseen first. One that is seen never does. */
export function viewsToRest({ views, seen }: Pick<AppViews, 'views' | 'seen'>, limit: number): string[] {
  const running = views.filter(({ isResting }) => !isResting);
  return running
    .filter(({ id }) => !seen.has(id))
    .sort((left, right) => left.lookedAt - right.lookedAt)
    .slice(0, Math.max(0, running.length - limit))
    .map(({ id }) => id);
}

export async function restView(id: string): Promise<void> {
  await stop(id);
  if (appViews.getState().seen.has(id)) reloadView(id);
  else changeView(id, { isResting: true });
}

export const isWaiting = ({ waits = false, shown }: AppView): boolean => waits && !shown;

export const isSameApp = (one: Pick<AppView, 'serverName' | 'uri'>, other: Pick<AppView, 'serverName' | 'uri'>): boolean =>
  one.serverName === other.serverName && one.uri === other.uri;
