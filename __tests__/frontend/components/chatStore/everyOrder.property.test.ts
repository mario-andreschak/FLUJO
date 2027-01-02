import * as fc from 'fast-check';
import groupBy from 'lodash/groupBy';
import { NEW_CHAT, problemId } from '@/frontend/chat/store';
import { listGrouping } from '@/frontend/chat/store/listGrouping';
import { endIsLoaded } from '@/frontend/chat/store/messagePages';
import { startOfToday } from '@/frontend/chat/store/timeWords';
import { openWindow, settle, type ChatWindow } from '../../chat/chatWindow';
import { StandInDevice, standInSetup, StandInServer } from '../../chat/standInServer';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const chatIds = ['chat-0', 'chat-1', 'chat-2'];
const chat = fc.constantFrom(...chatIds);
/** Also the chats that the person started in this test. */
const anyChat = fc.constantFrom(...chatIds, 'new-0', 'new-1');
const which = fc.nat({ max: 1 });
const number = fc.nat({ max: 5 });
const route = fc.constantFrom(
  'list', 'openChat', 'messages', 'sendMessage', 'patchMessage', 'deleteMessage', 'stopChat', 'changeSetup',
  'renameChat', 'markChats', 'deleteChats', 'restoreChats', 'needsYou', 'answerMatter',
);

/** Something that happens on the server or in another window. */
const onServer = fc.oneof(
  fc.record({ do: fc.constant('write' as const), chat, number }),
  fc.record({ do: fc.constant('finishWriting' as const), chat }),
  fc.record({ do: fc.constant('addMessage' as const), chat }),
  fc.record({ do: fc.constant('startRun' as const), chat }),
  fc.record({ do: fc.constant('finishRun' as const), chat }),
  fc.record({ do: fc.constant('tool' as const), chat, number }),
  fc.record({ do: fc.constant('helper' as const), chat }),
  fc.record({ do: fc.constant('ask' as const), chat, number }),
  fc.record({ do: fc.constant('answerElsewhere' as const), number }),
  fc.record({ do: fc.constant('changeRow' as const), chat, number }),
  fc.record({ do: fc.constant('failWaiting' as const), chat }),
  fc.record({ do: fc.constant('full' as const), isFull: fc.boolean() }),
  fc.record({ do: fc.constant('goBack' as const), chat, number }),
  fc.record({ do: fc.constant('takeOutOfChat' as const), chat, number }),
  fc.record({ do: fc.constant('leaveMemory' as const), chat, number }),
  fc.record({ do: fc.constant('restart' as const) }),
  fc.record({ do: fc.constant('forgetWords' as const) }),
);

/** Something the person does in one of the two windows. */
const byPerson = fc.oneof(
  fc.record({ do: fc.constant('open' as const), which, chat: anyChat }),
  fc.record({ do: fc.constant('send' as const), which, chat: anyChat, when: fc.constantFrom('now' as const, 'after' as const) }),
  fc.record({ do: fc.constant('startChat' as const), which }),
  fc.record({ do: fc.constant('changeWaiting' as const), which, chat: anyChat, sendNow: fc.boolean() }),
  fc.record({ do: fc.constant('takeOut' as const), which, chat: anyChat }),
  fc.record({ do: fc.constant('edit' as const), which, chat: anyChat }),
  fc.record({ do: fc.constant('rename' as const), which, chat: anyChat, number }),
  fc.record({ do: fc.constant('mark' as const), which, chat: anyChat, pinned: fc.constantFrom(true, null) }),
  fc.record({ do: fc.constant('setup' as const), which, chat, number }),
  fc.record({ do: fc.constant('delete' as const), which, chat: anyChat }),
  fc.record({ do: fc.constant('restore' as const), which, chat: anyChat }),
  fc.record({ do: fc.constant('stop' as const), which, chat: anyChat }),
  fc.record({ do: fc.constant('answer' as const), which, number }),
  fc.record({ do: fc.constant('readBack' as const), which }),
  fc.record({ do: fc.constant('jump' as const), which, number }),
  fc.record({ do: fc.constant('moreChats' as const), which }),
  fc.record({ do: fc.constant('reload' as const), which }),
);

/** Something the network does to one of the two windows. */
const onTheWay = fc.oneof(
  fc.record({ do: fc.constant('time' as const), milliseconds: fc.constantFrom(1, 20, 700, 5_000) }),
  fc.record({ do: fc.constant('hold' as const), which }),
  fc.record({ do: fc.constant('release' as const), which, backwards: fc.boolean() }),
  fc.record({ do: fc.constant('holdWords' as const), which }),
  fc.record({ do: fc.constant('deliver' as const), which, how: fc.constantFrom('all', 'twice', 'without the first', 'backwards') }),
  fc.record({ do: fc.constant('offline' as const), which, offline: fc.boolean() }),
  fc.record({ do: fc.constant('refuse' as const), which, route, status: fc.constantFrom(400, 409, 429, 500, 503) }),
  fc.record({ do: fc.constant('lose' as const), which, route }),
  fc.record({ do: fc.constant('breakStreams' as const) }),
);

type Step = typeof onServer extends fc.Arbitrary<infer One> ? One
  | (typeof byPerson extends fc.Arbitrary<infer Two> ? Two : never)
  | (typeof onTheWay extends fc.Arbitrary<infer Three> ? Three : never) : never;

/** One text may be several that the person wrote: a message that was taken back into the box stands before the next one. */
const partsOf = (text: string) => text.split('\n\n');

async function play(steps: Step[]) {
  const server = new StandInServer();
  const talk = Array.from({ length: 150 }, (_, index) => ({
    id: `m-${index}`, role: 'assistant' as const, content: `Text ${index}`, timestamp: index + 1,
  }));
  chatIds.forEach((id, index) => server.addChat({ id, messages: index ? [] : talk }));
  for (let index = 0; index < 80; index += 1) server.addChat({ id: `other-${index}`, updatedAt: -index });
  const device = new StandInDevice();
  const windows = [await openWindow(server, { chat: chatIds[0], device }), await openWindow(server, { chat: chatIds[0], device })];
  const sent = new Map<string, string>();
  const started: string[] = [];
  /** Chats started in this test that a window deleted, and which window. */
  const deleted = new Map<string, number>();
  let count = 0;
  const waiting = (page: ChatWindow, id: string) => page.content(id)?.outbox[0]?.clientId;
  /** The person writes into the box behind what stands there. Sending takes all of it. */
  const written = (page: ChatWindow, box: string, words: string) => {
    const before = page.state().drafts.get(box)?.text;
    page.store.changeDraft(box, { text: before ? `${before}\n\n${words}` : words });
    return page.state().drafts.get(box)!.text;
  };

  const take = async (step: Step): Promise<void> => {
    count += 1;
    switch (step.do) {
      case 'write': return server.write(step.chat, `answer-${step.number}`, `${count} `);
      case 'finishWriting': return server.finishWriting(step.chat);
      case 'addMessage': return server.addMessage(step.chat, { id: `added-${count}` });
      case 'startRun': return server.startRun(step.chat);
      case 'finishRun': return server.finishRun(step.chat);
      case 'tool': {
        const known = server.talk(step.chat).run?.steps.some(({ id }) => id === `tool-${step.number}`);
        return known ? server.finishTool(step.chat, `tool-${step.number}`) : server.callTool(step.chat, `tool-${step.number}`);
      }
      case 'helper': return server.event(step.chat, {
        type: 'model:delta', depth: 1, messageId: 'helper', kind: 'text', delta: 'Helper',
      });
      case 'ask': return server.ask(step.chat, `question-${step.number}`);
      case 'answerElsewhere': {
        const id = server.openMatters()[step.number];
        if (id) server.answer(id, { action: 'decline' });
        return;
      }
      case 'changeRow': return server.changeRow(step.chat, { activity: `${count}`, lastUserMessageAt: server.now() - step.number });
      case 'failWaiting': return server.failWaiting(step.chat);
      case 'full': server.isFull = step.isFull; return;
      case 'goBack': return server.goBack(step.chat, step.number);
      case 'takeOutOfChat': return server.takeOutOfChat(step.chat, step.number);
      case 'leaveMemory': return server.leaveMemory(step.chat, step.number);
      case 'restart': return server.restart();
      case 'forgetWords': return server.forgetWords();
      case 'breakStreams': return server.breakStreams();
      case 'time': return settle(step.milliseconds);
    }
    const page = windows[step.which];
    const { store, network } = page;
    switch (step.do) {
      case 'open': return store.openChat(step.chat);
      case 'send':
        sent.set(`Mine ${count}`, step.chat);
        return store.send(step.chat, { text: written(page, step.chat, `Mine ${count}`), when: step.when });
      case 'startChat': {
        const text = written(page, NEW_CHAT, `New ${count}`);
        started.push(store.startChat({ text, setup: standInSetup }));
        for (const part of partsOf(text)) sent.set(part, started.at(-1)!);
        return;
      }
      case 'changeWaiting': {
        const id = waiting(page, step.chat);
        if (id) void store.changeMessage(step.chat, id, step.sendNow ? { when: 'now' } : { text: `Changed ${count}` });
        return;
      }
      case 'takeOut': {
        const message = page.content(step.chat)?.outbox[0];
        if (!message) return;
        for (const part of partsOf(message.text)) sent.delete(part);
        void store.removeMessage(step.chat, message.clientId);
        return;
      }
      case 'edit': {
        const id = waiting(page, step.chat);
        if (id) void store.editMessage(step.chat, id);
        return;
      }
      case 'rename': return void store.renameChat(step.chat, `Name ${count}`);
      case 'mark': return void store.markChats([step.chat, 'other-3'], { pinned: step.pinned });
      case 'setup': return void store.changeSetup(step.chat, { ...standInSetup, instructions: `${count}` });
      case 'delete':
        for (const [text, chat] of [...sent]) if (chat === step.chat) sent.delete(text);
        if (started.includes(step.chat)) deleted.set(step.chat, step.which);
        return void store.deleteChats([step.chat]);
      case 'restore':
        deleted.delete(step.chat);
        return void store.restoreChats([step.chat]);
      case 'stop': return void store.stopChat(step.chat);
      case 'answer': {
        const id = [...page.state().matters.keys()][step.number];
        if (id) void store.answerMatter(id, { action: 'answer', answers: [[`${count}`]] });
        return;
      }
      case 'readBack': {
        const opened = page.state().openedChat!;
        const before = page.content(opened)?.pages.findLast(shown => shown.before)?.before;
        if (before) void store.readBefore(opened, before);
        return;
      }
      case 'jump': return void store.readAround(chatIds[0], `m-${step.number * 10}`);
      case 'moreChats': return void store.showMore();
      case 'reload': {
        page.stop();
        network.offline = true;
        for (const [id, window] of [...deleted]) if (window === step.which) deleted.delete(id);
        windows[step.which] = await openWindow(server, { chat: page.state().openedChat, device });
        return;
      }
      case 'hold': network.held ??= []; return;
      case 'release': return network.release(held => step.backwards ? held.reverse() : held);
      case 'holdWords': network.heldWords ??= []; return;
      case 'deliver': return network.deliver(words => ({
        all: words,
        twice: [...words, ...words],
        'without the first': words.slice(1),
        backwards: [...words].reverse(),
      })[step.how]!);
      case 'offline': network.offline = step.offline; return;
      case 'refuse': return network.refuseNext(step.route, step.status);
      case 'lose': return network.loseNextAnswer(step.route);
    }
  };

  for (const step of steps) {
    const fresh = 'chat' in step && step.chat.startsWith('new-') ? Number(step.chat.slice(4)) : undefined;
    if (fresh === undefined) await take(step);
    else if (started[fresh]) await take({ ...step, chat: started[fresh] } as Step);
  }

  for (const { network } of windows) {
    network.offline = false;
    network.release();
    network.deliver();
  }
  server.isFull = false;
  for (const id of server.wholeList()) server.takeMessages(id);
  await settle(200_000);
  return { server, windows, device, sent, deleted };
}

function compare({ server, windows, device, sent, deleted }: Awaited<ReturnType<typeof play>>) {
  const refused = [...device.unsent.values()].filter(message => message.refused).flatMap(message => partsOf(message.text));
  const inBoxes = windows.flatMap(page => [...page.state().drafts.values()].flatMap(draft => partsOf(draft.text)));
  const stillHere = new Set([...refused, ...inBoxes]);
  const arrived = new Set([...server.gotTexts].flatMap(partsOf));
  expect([...sent.keys()].filter(text => !arrived.has(text) && !stillHere.has(text))).toEqual([]);

  for (const [id, window] of deleted) {
    if (!windows[window].state().problems.has(`delete:${id}`)) expect(server.wholeList()).not.toContain(id);
  }

  for (const page of windows) {
    const state = page.state();
    expect(state.connected).toBe(true);
    expect([...state.problems.values()].map(problem => problem.key).filter(key => [
      'chat.page.listNotLoaded', 'chat.page.mattersNotLoaded', 'chat.page.chatNotLoadedYet', 'chat.page.notSavedYet',
      'chat.page.onlyInThisWindow', 'chat.draft.notSaved', 'chat.draft.notRead',
    ].includes(key))).toEqual([]);

    const refusedNewChats = [...state.rows.keys()].filter(id => !server.has(id));
    const order = state.list.order.filter(id => !refusedNewChats.includes(id));
    const { groupOf } = listGrouping('day', startOfToday());
    const [known, all] = [order, server.wholeList()].map(ids => groupBy(ids, id => groupOf(server.row(id)).key));
    expect(order).toEqual(Object.entries(all).flatMap(([key, ids]) => ids.slice(0, known[key]?.length ?? 0)));
    if (!state.list.more) expect(order).toEqual(server.wholeList());
    for (const id of order) expect(state.rows.get(id)).toEqual(server.row(id));
    expect([...state.matters.keys()].sort()).toEqual(server.openMatters());

    const opened = state.openedChat!;
    const shown = page.content(opened)!;
    if (!server.has(opened)) {
      for (const message of shown?.outbox ?? []) expect(message.state).toBe('failed');
      continue;
    }
    if (server.row(opened)!.deletedAt !== undefined) {
      const isDeleted = state.rows.get(opened)?.deletedAt !== undefined;
      const said = state.problems.get(problemId('chat', opened))?.key ?? (isDeleted ? 'chat.page.chatDeleted' : 'nothing');
      expect(['chat.page.chatDeleted', 'chat.page.chatNotHere']).toContain(said);
      continue;
    }
    const real = server.talk(opened);
    expect(shown.setup).toEqual(real.setup);
    expect(shown.run).toEqual(real.run);
    expect(shown.stopping).toBeUndefined();
    expect([shown.open?.id, shown.open?.content]).toEqual([real.open?.id, real.open?.content]);

    const ids = real.messages.map(message => message.id);
    let place = -1;
    shown.pages.forEach((part, index) => {
      const first = ids.indexOf(part.messages[0]?.id);
      if (part.messages.length) {
        expect(part.messages).toEqual(real.messages.slice(first, first + part.messages.length));
        expect(first).toBeGreaterThan(place);
        expect(part.before !== undefined).toBe(index === 0 ? first > 0 : first !== place + 1);
        place = first + part.messages.length - 1;
      }
    });
    expect(endIsLoaded(shown.pages)).toBe(place === ids.length - 1);

    const mine = shown.outbox.filter(message => message.problem);
    expect(shown.outbox.filter(message => !message.problem)).toEqual(real.outbox);
    for (const message of mine) expect(message.state).toBe('failed');
    expect(new Set([...ids, ...shown.outbox.map(message => message.clientId)]).size).toBe(ids.length + shown.outbox.length);
  }
}

const runs = Number(process.env.CHAT_STORE_RUNS ?? 60);

/** Orders that once ended wrong. */
const foundBefore: Step[][] = [
  [
    { do: 'startChat', which: 0 },
    { do: 'readBack', which: 0 },
    { do: 'lose', which: 0, route: 'list' },
    { do: 'open', which: 1, chat: 'new-0' },
  ],
  [
    { do: 'startChat', which: 1 },
    { do: 'open', which: 0, chat: 'new-0' },
    { do: 'forgetWords' },
  ],
  [
    { do: 'mark', which: 0, chat: 'chat-0', pinned: true },
    { do: 'holdWords', which: 1 },
    { do: 'helper', chat: 'chat-1' },
    { do: 'deliver', which: 1, how: 'without the first' },
  ],
  [
    { do: 'restart' },
    { do: 'delete', which: 0, chat: 'chat-0' },
    { do: 'stop', which: 0, chat: 'chat-0' },
    { do: 'takeOut', which: 0, chat: 'chat-0' },
  ],
  [
    { do: 'open', which: 0, chat: 'chat-1' },
    { do: 'write', chat: 'chat-1', number: 0 },
    { do: 'restart' },
    { do: 'setup', which: 0, chat: 'chat-0', number: 0 },
    { do: 'delete', which: 0, chat: 'chat-0' },
  ],
  [
    { do: 'restart' },
    { do: 'startChat', which: 0 },
    { do: 'write', chat: 'chat-0', number: 0 },
    { do: 'startChat', which: 0 },
    { do: 'delete', which: 1, chat: 'new-0' },
    { do: 'rename', which: 0, chat: 'chat-0', number: 0 },
  ],
  [
    { do: 'delete', which: 0, chat: 'chat-0' },
    { do: 'breakStreams' },
    { do: 'holdWords', which: 0 },
    { do: 'reload', which: 0 },
  ],
  [
    { do: 'startChat', which: 0 },
    { do: 'edit', which: 0, chat: 'new-0' },
    { do: 'startChat', which: 0 },
    { do: 'open', which: 0, chat: 'chat-0' },
  ],
  [
    { do: 'send', which: 0, chat: 'chat-0', when: 'now' },
    { do: 'edit', which: 0, chat: 'chat-0' },
    { do: 'send', which: 0, chat: 'chat-0', when: 'now' },
  ],
];

describe('whatever order things happen and arrive in', () => {
  it('both windows end with what the server has, and no message is lost', async () => {
    await fc.assert(fc.asyncProperty(
      fc.array(fc.oneof({ weight: 3, arbitrary: onServer }, { weight: 3, arbitrary: byPerson }, { weight: 4, arbitrary: onTheWay }), {
        minLength: 1,
        maxLength: 40,
      }),
      async steps => {
        const end = await play(steps as Step[]);
        try {
          compare(end);
        } finally {
          for (const page of end.windows) page.stop();
          jest.clearAllTimers();
        }
      },
    ), { numRuns: runs, examples: foundBefore.map(steps => [steps]) });
  }, runs * 5_000);
});
