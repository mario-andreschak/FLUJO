"use client";

import { holdLock } from '@/frontend/utils/windowLock';
import { DEFAULT_WORKSPACE, getSelectedWorkspace, isValidWorkspaceName, withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { CHANGE_TOPICS, type ChangeTopic, type ChangeWord } from '@/shared/types/changes';
import type { ChatPageStreamRequest, ChatPageWord, FleetWord, SharedPageWord, SharedPositions } from '@/shared/types/chatPage';
import { v4 as uuidv4 } from 'uuid';
import { serverNow } from './serverClock';

/**
 * All windows of a browser hear FLUJO on one connection, because a browser allows only a few to one address and they
 * would be used up by a few windows. The window that holds the lock has the connection. The others tell it what they
 * want to hear, and it passes them the words. When it goes away the next one takes over and asks everybody again.
 */

/** The numbers say how far the copies of the page are. */
export interface Wish {
  page?: ChatPageStreamRequest;
  changes?: true;
  /** `after`: the last event the page has. */
  fleet?: { after?: string };
}
export type HeardWord = ChatPageWord | ChangeWord | FleetWord;

export interface Listener {
  /** Asked again when another window takes over. */
  wish: () => Wish;
  hear: (word: HeardWord) => void;
  /** Nothing more is heard. Whoever still wants to listen begins anew. */
  lost: () => void;
}

type SharedWord = SharedPageWord | ChangeWord | FleetWord;
type Hello = Extract<SharedPageWord, { type: 'hello' }>;
type Message =
  | { says: 'who' }
  | { says: 'join'; id: string; wish: Wish }
  | { says: 'leave'; id: string }
  | { says: 'soon' | 'lost'; to: string[] }
  | { says: 'word'; to: string[]; word: SharedWord };

const ADDRESS = '/v1/chat/stream';
/** Longer than windows need to agree on another one when the one with the connection broke. */
const ANSWERS_WITHIN_MS = 8_000;
const WORDS = Object.keys({
  hello: 0, ping: 0, list: 0, matters: 0, chat: 0, 'chat-reset': 0, outbox: 0, setup: 0, unchanged: 0, changed: 0, fleet: 0,
} satisfies Record<SharedWord['type'], 0>) as Array<SharedWord['type']>;

interface Connection {
  source: EventSource;
  ids: Set<string>;
  saysChanges: boolean;
  openedAt: number;
  heardAt: number;
  hello?: Hello;
  told: SharedPositions;
  lastEvent?: string;
  changedAt: Map<ChangeTopic, number>;
}

const lowest = (numbers: Array<number | undefined>) => {
  const known = numbers.filter(number => number !== undefined);
  return known.length > 0 ? Math.min(...known) : undefined;
};

const chatOf = (word: SharedWord) => word.type === 'chat' ? word.data.event.conversationId
  : word.type === 'chat-reset' || word.type === 'outbox' || word.type === 'setup' ? word.data.chat : undefined;

function note(connection: Connection, word: SharedWord): void {
  const { told, changedAt } = connection;
  connection.heardAt = Date.now();
  switch (word.type) {
    case 'hello':
      connection.hello = word;
      connection.told = word.data.from;
      return;
    case 'ping': connection.told = word.data.from; return;
    case 'list':
    case 'matters': told[word.type] = word.data.version; return;
    case 'chat': told.chats[word.data.event.conversationId] = word.data.event.seq; return;
    case 'unchanged': for (const topic of CHANGE_TOPICS) changedAt.set(topic, Date.now() - word.data[topic]); return;
    case 'changed': for (const topic of word.data.topics) changedAt.set(topic, Date.now()); return;
    case 'fleet': connection.lastEvent = word.data.id; return;
    default: told.chats[word.data.chat] = word.data.seq;
  }
}

/** Has the one connection for everybody that joins, and says who each word is for. */
function haveConnection(workspace: string, pass: (message: Message) => void) {
  const wishes = new Map<string, Wish>();
  let serving: Connection | undefined;
  let opening: Connection | undefined;
  /** The last one that served, also when it broke: it knows how far everybody is. */
  let last: Connection | undefined;
  let isWanted = false;

  const wishesNow = (): Wish[] => [...wishes].map(([id, wish]) => {
    if (!last?.ids.has(id)) return wish;
    const { told, lastEvent } = last;
    return {
      ...wish,
      ...(wish.page && { page: { list: told.list, matters: told.matters, chat: wish.page.chat, from: wish.page.chat && told.chats[wish.page.chat] } }),
      ...(wish.fleet && { fleet: { after: lastEvent ?? wish.fleet.after } }),
    } as Wish;
  });

  /** What a page that only wants to know what changed has to hear first, without another connection. */
  const sayAgain = (id: string, { hello, changedAt }: Connection) => {
    pass({ says: 'word', to: [id], word: { ...hello!, data: { ...hello!.data, now: serverNow() } } });
    if (changedAt.size === 0) return;
    const data = Object.fromEntries([...changedAt].map(([topic, at]) => [topic, Date.now() - at])) as Record<ChangeTopic, number>;
    pass({ says: 'word', to: [id], word: { type: 'unchanged', data } });
  };

  const isServed = () => {
    if (!serving?.hello || Date.now() - serving.heardAt > serving.hello.data.pingEvery * 1.5) return false;
    for (const [id, wish] of wishes) {
      if (serving.ids.has(id)) continue;
      if (!serving.saysChanges || wish.page || wish.fleet) return false;
      serving.ids.add(id);
      sayAgain(id, serving);
    }
    return true;
  };

  const open = () => {
    if (!isWanted || opening || wishes.size === 0) return;
    isWanted = false;
    if (isServed()) return;
    const wanted = wishesNow();
    const pages = wanted.flatMap(({ page }) => page ?? []);
    const saysChanges = pages.length === 0 || wanted.some(({ changes }) => changes);
    const query = new URLSearchParams();
    for (const part of ['list', 'matters'] as const) {
      const number = lowest(pages.map(page => page[part]));
      if (number !== undefined) query.set(part, String(number));
    }
    for (const chat of new Set(pages.flatMap(page => page.chat ?? []))) {
      query.append('chat', chat);
      query.append('from', String(lowest(pages.filter(page => page.chat === chat).map(({ from }) => from)) ?? ''));
    }
    if (saysChanges) query.set('changes', pages.length > 0 ? 'too' : 'only');
    for (const after of new Set(wanted.flatMap(({ fleet }) => fleet ? fleet.after ?? '' : []))) query.append('fleet', after);

    const text = query.toString();
    const source = new EventSource(withWorkspaceUrl(text ? `${ADDRESS}?${text}` : ADDRESS, workspace));
    const connection: Connection = {
      source, ids: new Set(wishes.keys()), saysChanges, openedAt: Date.now(), heardAt: Date.now(), told: { chats: {} }, changedAt: new Map(),
    };
    opening = connection;
    source.onerror = () => broke(connection);
    for (const type of WORDS) {
      source.addEventListener(type, event => {
        if (connection !== serving && connection !== opening) return;
        let word: SharedWord;
        try {
          word = { type, data: JSON.parse((event as MessageEvent<string>).data) } as SharedWord;
        } catch {
          broke(connection);
          return;
        }
        note(connection, word);
        if (word.type === 'hello' && connection === opening) {
          serving?.source.close();
          serving = last = connection;
          opening = undefined;
          const { leftOut = [] } = word.data;
          lose(connection, id => leftOut.some(part => wishes.get(id)?.[part]));
        }
        pass({ says: 'word', to: [...connection.ids], word });
        if (word.type === 'hello') open();
      });
    }
  };

  const lose = (connection: Connection, isLost: (id: string) => unknown) => {
    const to = [...connection.ids].filter(isLost);
    for (const id of to) {
      wishes.delete(id);
      connection.ids.delete(id);
    }
    pass({ says: 'lost', to });
  };

  /** Whoever joins at the same moment gets the same connection. */
  const openSoon = () => {
    isWanted = true;
    void Promise.resolve().then(open);
  };

  const broke = (connection: Connection) => {
    connection.source.close();
    const hasServed = connection === serving;
    if (hasServed) serving = undefined;
    else if (connection === opening) opening = undefined;
    else return;
    if (hasServed && !opening && Date.now() - connection.openedAt > connection.hello!.data.pingEvery) {
      openSoon();
      return;
    }
    const goesOn = opening ?? serving;
    lose(connection, id => !goesOn?.ids.has(id));
    open();
  };

  return {
    join(id: string, wish: Wish) {
      wishes.set(id, wish);
      pass({ says: 'soon', to: [id] });
      openSoon();
    },
    leave(id: string) {
      wishes.delete(id);
      serving?.ids.delete(id);
      if (!opening?.ids.delete(id) || opening.ids.size > 0) return;
      opening.source.close();
      opening = undefined;
      open();
    },
    end() {
      wishes.clear();
      serving?.source.close();
      opening?.source.close();
      serving = opening = undefined;
    },
  };
}

const positionsFor = ({ chats, ...page }: SharedPositions, wish: Wish) => wish.page
  ? { ...page, ...(wish.page.chat !== undefined && { chat: chats[wish.page.chat] }) } : {};

/** The word as this listener hears it, if it is for it at all. */
function wordFor({ page, changes, fleet }: Wish, word: SharedWord): HeardWord | undefined {
  switch (word.type) {
    case 'hello':
    case 'ping': return { ...word, data: { ...word.data, from: positionsFor(word.data.from, { page }) } } as ChatPageWord;
    case 'unchanged':
    case 'changed': return changes && word;
    case 'fleet': return fleet && word;
    case 'list':
    case 'matters': return page && word;
    default: return page?.chat === chatOf(word) ? word : undefined;
  }
}

/** This window among the others. */
function joinWindows(address: string, workspace: string, onEnd: () => void) {
  const own = new Map<string, { listener: Listener; wish: Wish }>();
  let channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(address) : undefined;
  let connection: ReturnType<typeof haveConnection> | undefined;
  let letGo = () => {};
  let unanswered: ReturnType<typeof setTimeout> | undefined;
  const over: Array<() => void> = [];

  const tellHolder = (message: Extract<Message, { id: string }>) => {
    if (!connection) channel?.postMessage(message);
    else if (message.says === 'join') connection.join(message.id, message.wish);
    else connection.leave(message.id);
  };

  const join = (id: string) => {
    const member = own.get(id)!;
    member.wish = member.listener.wish();
    if (!connection) unanswered ??= setTimeout(goAlone, ANSWERS_WITHIN_MS);
    tellHolder({ says: 'join', id, wish: member.wish });
  };

  const hear = (message: Message) => {
    if (message.says === 'who') {
      for (const id of own.keys()) join(id);
    } else if (message.says === 'join' || message.says === 'leave') {
      if (connection) tellHolder(message);
    } else {
      const members = message.to.flatMap(id => own.get(id) ?? []);
      if (members.length === 0) return;
      clearTimeout(unanswered);
      unanswered = undefined;
      for (const { listener, wish } of members) {
        if (message.says === 'lost') listener.lost();
        const word = message.says === 'word' && wordFor(wish, message.word);
        if (word) listener.hear(word);
      }
    }
  };

  const takeOver = () => {
    const mine = haveConnection(workspace, message => {
      channel?.postMessage(message);
      hear(message);
    });
    connection = mine;
    channel?.postMessage({ says: 'who' });
    hear({ says: 'who' });
    return () => {
      mine.end();
      connection = undefined;
    };
  };

  /** The window with the connection does not answer, so this one has its own. */
  const goAlone = () => {
    channel?.close();
    channel = undefined;
    letGo();
    letGo = takeOver();
  };

  const leave = () => { for (const id of own.keys()) tellHolder({ says: 'leave', id }); };
  const isBack = ({ persisted }: PageTransitionEvent) => { if (persisted) for (const { listener } of [...own.values()]) listener.lost(); };

  const end = () => {
    clearTimeout(unanswered);
    letGo();
    channel?.close();
    over.forEach(finish => finish());
    onEnd();
  };

  if (channel) {
    channel.onmessage = ({ data }: MessageEvent<Message>) => hear(data);
    letGo = holdLock(address, 'exclusive', takeOver);
    window.addEventListener('pagehide', leave);
    window.addEventListener('pageshow', isBack);
    over.push(() => {
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('pageshow', isBack);
    });
  } else letGo = takeOver();

  return (listener: Listener): (() => void) => {
    const id = uuidv4();
    own.set(id, { listener, wish: {} });
    join(id);
    return () => {
      if (!own.delete(id)) return;
      tellHolder({ says: 'leave', id });
      if (own.size === 0) end();
    };
  };
}

const joined = new Map<string, ReturnType<typeof joinWindows>>();

/** Hears what FLUJO says about the workspace of this window (or `workspace`) until the returned function is called. */
export function listen(listener: Listener, workspace = getSelectedWorkspace()): () => void {
  const target = isValidWorkspaceName(workspace) ? workspace : DEFAULT_WORKSPACE;
  const address = withWorkspaceUrl(ADDRESS, target);
  let join = joined.get(address);
  if (!join) {
    join = joinWindows(address, target, () => joined.delete(address));
    joined.set(address, join);
  }
  return join(listener);
}
