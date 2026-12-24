import { promises as fs } from 'node:fs';
import path from 'node:path';
import { conversationLogFile, conversationMessageFiles, conversationStateFile, listConversationFileMetadata }
  from '@/backend/execution/flow/conversationFiles';
import { copyConversation } from '@/backend/execution/flow/copyConversation';
import { appendAsOne, appendRawForState, readConversationLog, projectMessages, replaceConversationTranscript }
  from '@/backend/execution/flow/conversationLog';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { readConversationPage } from '@/backend/execution/flow/conversationPage';
import { removeFromChat } from '@/backend/execution/flow/removeFromChat';
import { eventsOfShownMessages, shownMessages } from '@/backend/execution/flow/shownMessages';
import type { SharedState } from '@/backend/execution/flow/types';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { RawExecutionEvent } from '@/shared/types/execution/events';
import { addAndSave, messageFiles, newChat, restartFlujo, savedFile, saveChat, says, keepLogsNextToChats }
  from '../helpers/chatOnDisk';
import { powerCutAt, writesDoNotWaitForTheDisk } from '../helpers/powerCut';

type Entry = { id: string; text: unknown; nested: boolean; given: boolean };

/** What a chat holds, kept in the simplest possible way. */
class SimpleChat {
  constructor(readonly entries: Entry[] = []) {}

  after(events: readonly RawExecutionEvent[]): SimpleChat {
    const entries = [...this.entries];
    for (const event of events) {
      if (event.type === 'message') {
        const nested = (event.depth ?? 0) > 0;
        const entry = { id: event.message.id, text: event.message.content, nested, given: !nested };
        const at = entries.findIndex(({ id }) => id === entry.id);
        if (at < 0) entries.push(entry); else entries[at] = entry;
      } else if (event.type === 'message:removed') {
        const at = entries.findIndex(({ id }) => id === event.messageId);
        if (at < 0) continue;
        if (event.fromChat) entries.splice(at, 1); else entries[at] = { ...entries[at], given: false };
      }
    }
    return new SimpleChat(entries);
  }

  get shown() { return this.entries.map(({ id, text }) => `${id}: ${text}`); }
  get given() { return this.entries.filter(entry => entry.given).map(({ id, text }) => `${id}: ${text}`); }
}

const lines = (messages: readonly FlujoChatMessage[]) => messages.map(message => `${message.id}: ${message.content}`);
const holds = (state: SharedState, chat: SimpleChat) =>
  JSON.stringify([lines(shownMessages(state)), lines(state.messages)]) === JSON.stringify([chat.shown, chat.given]);

function numbers(seed: number) {
  let value = seed;
  return (below: number) => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return Math.floor((value / 2 ** 32) * below);
  };
}

type Change = { events: RawExecutionEvent[]; atOnce?: boolean; run: () => Promise<void> };
type Changes = Record<'add' | 'nested' | 'stream' | 'edit' | 'goBack' | 'leaveOut', (state: SharedState, pick: (below: number) => number) => Change>;
let newId = 0;

/** What people and runs do to a chat, each the way the app does it. */
const changes: Changes = {
  add(state, pick) {
    const messages = Array.from({ length: 1 + pick(3) }, () => says(`m${++newId}`, 'x'.repeat(pick(40))));
    return { events: messages.map(message => ({ type: 'message', message })), run: () => addAndSave(state, messages) };
  },
  nested(state) {
    const events: RawExecutionEvent[] = [{ type: 'message', message: says(`step${++newId}`), depth: 1 }];
    return { events, run: async () => { await appendRawForState(state, events); await saveChat(state); } };
  },
  stream(state) {
    const parts = ['Good', 'Good morn', 'Good morning'].map(text => says(`m${newId + 1}`, text, 'assistant'));
    newId++;
    const at = state.messages.length;
    return {
      events: parts.map(message => ({ type: 'message', message })),
      run: async () => {
        for (const message of parts) { state.messages[at] = message; await appendRawForState(state, [{ type: 'message', message }]); }
        await saveChat(state);
      },
    };
  },
  edit(state, pick) {
    const at = pick(state.messages.length), message = { ...state.messages[at], content: `edited ${++newId}` } as FlujoChatMessage;
    const events: RawExecutionEvent[] = [{ type: 'message', message }];
    return { events, run: async () => { state.messages[at] = message; await appendRawForState(state, events); await saveChat(state); } };
  },
  goBack(state, pick) {
    const shown = shownMessages(state), at = 1 + pick(shown.length - 1);
    const events: RawExecutionEvent[] = shown.slice(at).map(({ id }) => ({ type: 'message:removed', messageId: id, fromChat: true }));
    return { events, atOnce: true, run: async () => { await appendAsOne(state, removeFromChat(state, shown.slice(0, at), shown.slice(at))); await saveChat(state); } };
  },
  leaveOut(state, pick) {
    const kept = state.messages.filter((_, index) => index === 0 || pick(4) > 0), ids = new Set(kept.map(message => message.id));
    const events: RawExecutionEvent[] = state.messages.filter(({ id }) => !ids.has(id)).map(({ id }) => ({ type: 'message:removed', messageId: id }));
    return { events, atOnce: true, run: () => replaceConversationTranscript(state, kept) };
  },
};

async function open(conversationId: string): Promise<SharedState> {
  await restartFlujo(conversationId);
  return (await loadConversationState(conversationId, { throwOnReadError: true }))!;
}

/** After a power cut a chat holds what was logged until then: the change's first events, or all or nothing `atOnce`. */
function whatIsLeft(state: SharedState, before: SimpleChat, { events, atOnce }: Change): SimpleChat {
  for (let count = events.length; count >= 0; count -= atOnce ? events.length || 1 : 1) {
    const chat = before.after(events.slice(0, count));
    if (holds(state, chat)) return chat;
  }
  const after = before.after(events);
  throw new Error(`The chat holds something it never held: ${JSON.stringify({
    shown: lines(shownMessages(state)), given: lines(state.messages), before: [before.shown, before.given], after: [after.shown, after.given],
  }, null, 1).slice(0, 4_000)}`);
}

async function expectPagesOf(chat: SimpleChat, conversationId: string, pick: (below: number) => number): Promise<void> {
  await restartFlujo(conversationId);
  const limit = 1 + pick(5), at = pick(chat.shown.length), anchor = chat.entries[at]?.id;
  const middle = Math.max(0, Math.min(at - Math.floor((Math.min(limit, chat.shown.length) - 1) / 2), chat.shown.length - limit));
  const last = await readConversationPage(conversationId, { limit });
  expect([lines(last!.messages), last!.totalCount]).toEqual([chat.shown.slice(-limit), chat.shown.length]);
  if (!anchor) return;
  expect(lines((await readConversationPage(conversationId, { limit, before: anchor }))!.messages)).toEqual(chat.shown.slice(Math.max(0, at - limit), at));
  expect(lines((await readConversationPage(conversationId, { limit, after: anchor }))!.messages)).toEqual(chat.shown.slice(at + 1, at + 1 + limit));
  expect(lines((await readConversationPage(conversationId, { limit, around: anchor }))!.messages)).toEqual(chat.shown.slice(middle, middle + limit));
}

type ChatFolder = { folder: string; files: Array<{ file: string; bytes: Buffer }> };

async function filesOfChat(conversationId: string): Promise<ChatFolder[]> {
  const read = async (folder: string, files: readonly string[]): Promise<ChatFolder> => ({
    folder, files: await Promise.all(files.map(async file => ({ file, bytes: await fs.readFile(path.join(folder, file)) }))),
  });
  return [
    await read(conversationMessageFiles(conversationId), await messageFiles(conversationId)),
    await read(path.dirname(conversationStateFile(conversationId)), [`${conversationId}.json`]),
    await read(path.dirname(conversationLogFile(conversationId)), [`${conversationId}.jsonl`]),
  ];
}

async function putBack(conversationId: string, folders: readonly ChatFolder[]): Promise<void> {
  await fs.rm(conversationMessageFiles(conversationId), { recursive: true, force: true });
  for (const { folder, files } of folders) {
    await fs.mkdir(folder, { recursive: true });
    for (const { file, bytes } of files) await fs.writeFile(path.join(folder, file), bytes);
  }
}

beforeAll(keepLogsNextToChats);
beforeEach(writesDoNotWaitForTheDisk);
afterEach(() => jest.restoreAllMocks());

describe('a chat and a power cut', () => {
  it.each(Object.keys(changes) as Array<keyof Changes>)('is whole wherever the power goes out during "%s"', async kind => {
    const id = `cut-${kind}`;
    const start = newChat(id);
    let chat = new SimpleChat();
    const pick = numbers(7);
    for (const change of [changes.add, changes.add, changes.nested, changes.stream, changes.add, changes.leaveOut, changes.nested]) {
      const { events, run } = change(start, pick);
      await run();
      chat = chat.after(events);
    }
    await restartFlujo(id);
    const files = await filesOfChat(id);

    let cuts = 0;
    for (let finished = false; !finished; cuts++) {
      await putBack(id, files);
      const state = await open(id);
      const change = changes[kind](state, numbers(3)), { events, run } = change;
      const power = powerCutAt(cuts + 1);
      try { await run(); finished = power.changes() <= cuts; }
      catch { /* the process is gone */ }
      await restartFlujo(id);
      power.restore();

      const opened = await open(id);
      const left = whatIsLeft(opened, chat, change);
      if (finished) expect(left.shown).toEqual(chat.after(events).shown);
      await expectPagesOf(left, id, numbers(cuts));
      await addAndSave(opened, [says('goes-on')]);
      expect(holds(await open(id), left.after([{ type: 'message', message: says('goes-on') }]))).toBe(true);
    }
    expect(cuts).toBeGreaterThan(8);
  }, 120_000);

  it.each(Array.from({ length: 12 }, (_, seed) => seed + 1))('holds what a simple list would hold, run %i', async seed => {
    const id = `random-${seed}`, pick = numbers(seed);
    let state = newChat(id);
    let chat = new SimpleChat();
    await addAndSave(state, [says(`first-${seed}`)]);
    chat = chat.after([{ type: 'message', message: says(`first-${seed}`) }]);
    if (seed % 3 === 0) {
      const many = Array.from({ length: 450 }, (_, index) => says(`many-${index}`));
      await addAndSave(state, many);
      chat = chat.after(many.map(message => ({ type: 'message', message })));
    }

    for (let step = 0; step < 40; step++) {
      const kinds = Object.keys(changes) as Array<keyof Changes>;
      const change = changes[kinds[pick(kinds.length)]](state, pick), { events, run } = change;
      const power = pick(2) === 0 ? powerCutAt(1 + pick(30)) : undefined;
      let cut = false;
      try { await run(); } catch { cut = true; }
      if (cut || pick(4) === 0) {
        await restartFlujo(id);
        power?.restore();
        await expectPagesOf(whatIsLeft(await open(id), chat, change), id, pick);
        state = await open(id);
        chat = whatIsLeft(state, chat, change);
        if (!cut) expect(chat.shown).toEqual(chat.after(events).shown);
      } else {
        power?.restore();
        chat = chat.after(events);
        expect([lines(shownMessages(state)), lines(state.messages)]).toEqual([chat.shown, chat.given]);
      }
    }

    await saveChat(state);
    const names = (await savedFile(id)).messageSegments!.map(({ file }) => file);
    expect((await messageFiles(id)).sort()).toEqual([...names].sort());
    expect(lines(projectMessages((await readConversationLog(id))!))).toEqual(chat.shown);
  }, 120_000);

  it('copies a chat into a new one, or not at all', async () => {
    const source = newChat('fork-source');
    await addAndSave(source, [says('one'), says('two')]);
    await appendRawForState(source, [{ type: 'message', message: says('step'), depth: 1 }]);
    await replaceConversationTranscript(source, source.messages.slice(1));
    const part = shownMessages(source);
    const expected = new SimpleChat().after(eventsOfShownMessages(part));

    const savedChats = async () => new Set((await listConversationFileMetadata()).map(({ id }) => id));

    for (let step = 1, finished = false; !finished; step++) {
      const before = await savedChats();
      const power = powerCutAt(step);
      try {
        await copyConversation(source, part);
        finished = power.changes() < step;
      } catch { /* the process is gone */ }
      await restartFlujo();
      power.restore();
      const copies = [...(await savedChats()).difference(before)];
      if (finished) expect(copies).toHaveLength(1);
      for (const id of copies) expect(holds(await open(id), expected)).toBe(true);
    }
    expect(holds(await open('fork-source'), expected)).toBe(true);
  }, 120_000);

  it('never shows a reader half of a save', async () => {
    const id = 'read-while-saving', state = newChat(id);
    await addAndSave(state, Array.from({ length: 401 }, (_, index) => says(`m-${index}`)));
    let saving = true;
    const reads: number[] = [];
    const reading = (async () => {
      while (saving) {
        const page = await readConversationPage(id, { limit: 1_000 });
        expect(page!.messages.map(message => message.id)).toEqual(Array.from({ length: page!.totalCount }, (_, index) => `m-${index}`));
        reads.push(page!.totalCount);
      }
    })();
    for (let index = 401; index < 460; index++) await addAndSave(state, [says(`m-${index}`)]);
    saving = false;
    await reading;
    expect(reads).toEqual([...reads].sort((a, b) => a - b));
    expect(reads.length).toBeGreaterThan(3);
  }, 60_000);
});
