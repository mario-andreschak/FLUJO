'use client';

import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react';
import { useKeyedState } from '@/frontend/hooks/useKeyedState';
import { useHydrated } from '@/frontend/hooks/useBrowserValue';
import { canvasKey } from '@/frontend/components/Chat/canvasState';
import { readUiPreference, writeUiPreference } from '@/frontend/hooks/useUiPreference';
import { useChatStore } from '../store/react';

export type DetailsPart = 'progress' | 'files' | 'apps' | 'steps' | 'ai';
export type ProgressSection = 'goal' | 'todos' | 'team' | 'workflows' | 'helpers' | 'people';

/** Something opened inside a part. `title` stands beside the way back. */
export interface DetailsItem {
  kind: 'chat' | 'team' | 'workflow' | 'map' | 'file' | 'request';
  id: string;
  title: string;
  /** The chat it belongs to, when that is another one than the opened one. */
  chat?: string;
}

export interface DetailsPlace {
  part: DetailsPart;
  section?: ProgressSection;
  item?: DetailsItem;
}

interface OnThisDevice {
  isOpen: boolean;
  width: number;
  part: DetailsPart;
}

/** The view of an app, and the message somebody opened it from. */
export interface OpenedApp {
  serverName: string;
  uri: string;
  toolName?: string;
  messageId: string;
}

/** A new result of an app belongs into the view that is open. */
export const appKey = ({ serverName, uri }: Pick<OpenedApp, 'serverName' | 'uri'>) => canvasKey(serverName, uri);

/** What a chat has open in this window. */
interface InThisWindow {
  /** What was opened from what: the last one is shown, the way back goes through the others. */
  path: readonly DetailsItem[];
  apps: readonly OpenedApp[];
  /** The key of the app that is shown. */
  shownApp?: string;
  /** A goal somebody is writing and has not saved. */
  goalText?: string;
}

interface Call {
  section?: ProgressSection;
  count: number;
}

/** Here the panel leaves too little of the talk to write in it, so it opens only when somebody asks for it. */
export const COVERS_TALK = '(max-width: 799.95px)';
/** Here the panel lies over the edge of the talk, with the button that opened it. */
export const LIES_OVER_TALK = '(max-width: 1199.95px)';
const isClosedAtFirst = () => typeof window === 'undefined' || window.matchMedia(COVERS_TALK).matches;

const DEVICE_KEY = 'flujo-chat-details';
const WINDOW_KEY = 'flujo-chat-details-place';
const closed: OnThisDevice = { isOpen: false, width: 380, part: 'progress' };

const everyPart: readonly DetailsPart[] = ['progress', 'files', 'apps', 'steps', 'ai'];
/** Those who take part in a meeting have chats of their own, with the steps and the AI of each. */
const partsOfMeeting: ReadonlySet<DetailsPart> = new Set(['progress', 'files', 'apps']);

const nothingOpened: InThisWindow = { path: [], apps: [] };

function readWindow(): Record<string, InThisWindow> {
  try {
    return JSON.parse(window.sessionStorage.getItem(WINDOW_KEY) ?? '{}');
  } catch {
    return {};
  }
}

function writeWindow(chatId: string, place: InThisWindow): void {
  try {
    window.sessionStorage.setItem(WINDOW_KEY, JSON.stringify({ ...readWindow(), [chatId]: place }));
  } catch {
    return;
  }
}

/** The next time this chat is opened, its details begin with a whole part and not with something opened in it before. */
export function leaveOpened(chatId: string): void {
  const place = readWindow()[chatId];
  if (place?.path.length) writeWindow(chatId, { ...place, path: [] });
}

function usePlace(chatId: string, startsAt: DetailsPart | undefined, opensAtFirst: boolean) {
  const hydrated = useHydrated();
  const first = useMemo(() => {
    const device = {
      ...closed,
      ...readUiPreference<Partial<OnThisDevice>>(DEVICE_KEY, {}),
      ...(startsAt ? { isOpen: true, part: startsAt } : {}),
    };
    return {
      device: { ...device, isOpen: opensAtFirst || device.isOpen && !isClosedAtFirst() },
      saved: readWindow()[chatId] ?? nothingOpened,
    };
  }, [chatId, startsAt, opensAtFirst]);
  const [device, setDevice] = useKeyedState<OnThisDevice>(`${chatId} ${startsAt} ${opensAtFirst}`, first.device);
  const [saved, setSaved] = useKeyedState<InThisWindow>(chatId, first.saved);
  /** Somebody asked for a place, so the keyboard goes there. */
  const [call, setCall] = useKeyedState<Call | undefined>(chatId, undefined);
  const here = hydrated ? saved : nothingOpened;

  const changeDevice = useCallback((change: Partial<OnThisDevice>) => {
    setDevice(before => ({ ...before, ...change }));
    writeUiPreference(DEVICE_KEY, { ...readUiPreference<Partial<OnThisDevice>>(DEVICE_KEY, {}), ...change });
  }, [setDevice]);
  const changeHere = useCallback((change: (before: InThisWindow) => Partial<InThisWindow>) => setSaved(before => {
    const next = { ...before, ...change(before) };
    writeWindow(chatId, next);
    return next;
  }), [chatId, setSaved]);

  const close = useCallback(() => changeDevice({ isOpen: false }), [changeDevice]);
  const opensAtSteps = useChatStore(({ chats, rows }) => {
    const chat = chats.get(chatId);
    const hasProgress = chat?.setup?.answerer.kind === 'meeting' || Boolean(chat?.todos?.length) || Boolean(rows.get(chatId)?.parentConversationId);
    const hasSteps = Boolean(chat?.run) || Boolean(chat?.pages.some(({ messages }) => messages.some(({ processNodeId }) => processNodeId)));
    return !hasProgress && hasSteps;
  });
  const partOnOpen = device.part === 'progress' && opensAtSteps ? 'steps' : device.part;
  /** The talk of this chat stands beside the panel already, so the way to it leads out of the panel. */
  const isThisTalk = useCallback(({ kind, id }: DetailsItem) => kind === 'chat' && id === chatId, [chatId]);

  const actions = useMemo(() => ({
    /** Opens the panel where it was, or at a place. */
    open(place?: DetailsPlace) {
      if (place?.item && isThisTalk(place.item)) return close();
      changeDevice({ isOpen: true, part: place?.part ?? partOnOpen });
      const keyboardFollows = place !== undefined || window.matchMedia(LIES_OVER_TALK).matches;
      setCall(before => keyboardFollows ? { section: place?.section, count: (before?.count ?? 0) + 1 } : undefined);
      if (place) changeHere(() => ({ path: place.item ? [place.item] : [] }));
    },
    close,
    showPart(part: DetailsPart) {
      setCall(undefined);
      changeDevice({ part });
      changeHere(() => ({ path: [] }));
    },
    /** Goes from what is shown to something in it. */
    openItem: (item: DetailsItem) => isThisTalk(item) ? close() : changeHere(({ path }) => ({ path: [...path, item] })),
    back: () => changeHere(({ path }) => ({ path: path.slice(0, -1) })),
    /** Opens the view of an app large. */
    openApp(app: OpenedApp) {
      const key = appKey(app);
      setCall(before => ({ count: (before?.count ?? 0) + 1 }));
      changeDevice({ isOpen: true, part: 'apps' });
      changeHere(({ apps }) => ({
        path: [], shownApp: key, apps: apps.some(opened => appKey(opened) === key) ? apps : [...apps, app],
      }));
    },
    showApp: (key: string) => changeHere(() => ({ shownApp: key })),
    closeApp: (key: string) => changeHere(({ apps }) => ({ apps: apps.filter(app => appKey(app) !== key) })),
    /** Keeps what somebody writes until it is saved or given up. */
    writeGoal: (goalText: string | undefined) => changeHere(() => ({ goalText })),
    setWidth: (width: number) => changeDevice({ width }),
  }), [changeDevice, changeHere, close, isThisTalk, partOnOpen, setCall]);

  const isMeeting = useChatStore(({ chats }) => chats.get(chatId)?.setup?.answerer.kind === 'meeting');
  const hasApps = here.apps.length > 0;
  const parts = useMemo(
    () => everyPart.filter(part => (part !== 'apps' || hasApps) && (!isMeeting || partsOfMeeting.has(part))),
    [hasApps, isMeeting],
  );
  const part = parts.includes(device.part) ? device.part : 'progress';
  return useMemo(() => ({
    ...actions,
    chatId,
    isOpen: hydrated && device.isOpen,
    width: device.width,
    isMeeting,
    parts,
    part,
    path: here.path,
    apps: here.apps,
    shownApp: here.shownApp,
    goalText: here.goalText,
    call,
  }), [actions, chatId, hydrated, device.isOpen, device.width, isMeeting, parts, part, here, call]);
}

export type DetailsControls = ReturnType<typeof usePlace>;

const DetailsContext = createContext<DetailsControls | undefined>(undefined);

/**
 * Remembers where the panel is: whether it is open, how wide and with which part on this device, and what is opened
 * in it in this window. `startsAt` opens it for this chat without changing what the device remembers.
 * Where the panel covers the talk, every chat starts with its talk.
 */
export function DetailsProvider({ chatId, startsAt, opensAtFirst = false, children }: {
  chatId: string;
  startsAt?: DetailsPart;
  opensAtFirst?: boolean;
  children: ReactNode;
}) {
  return <DetailsContext value={usePlace(chatId, startsAt, opensAtFirst)}>{children}</DetailsContext>;
}

export function useOptionalDetails(): DetailsControls | undefined {
  return useContext(DetailsContext);
}

export function useDetails(): DetailsControls {
  const details = useContext(DetailsContext);
  if (!details) throw new Error('The details of a chat need a DetailsProvider around them.');
  return details;
}
