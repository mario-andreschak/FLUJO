import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  conversationLogFile,
  conversationMessageFiles,
  conversationStateFile,
  conversationStateFiles,
  loadConversationFile,
  loadConversationFileMetadata,
  pageConversationMessages,
  portableConversation,
  readConversationMessagePage,
  restoreConversationFile,
  savedConversationMessages,
} from '@/backend/execution/flow/conversationFiles';
import { appendRawForState, wholeConversation, readConversationLog } from '@/backend/execution/flow/conversationLog';
import { readConversationPage } from '@/backend/execution/flow/conversationPage';
import { loadConversationMetadataReadOnly, loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { shownMessages } from '@/backend/execution/flow/shownMessages';
import type { SharedState } from '@/backend/execution/flow/types';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { getWorkspaceDataDir } from '@/utils/workspace';
import { pausesAreOverAtOnce } from '../helpers/shortPauses';
import { addAndSave, messageFiles, newChat, restartFlujo, savedFile, saveChat, says, keepLogsNextToChats }
  from '../helpers/chatOnDisk';

const ids = (messages: readonly FlujoChatMessage[]) => messages.map(message => message.id);
const range = (from: number, to: number) => Array.from({ length: to - from }, (_, index) => `m-${from + index}`);
const manySay = (from: number, to: number) => range(from, to).map(id => says(id));

async function opened(conversationId: string): Promise<SharedState> {
  await restartFlujo(conversationId);
  return (await loadConversationState(conversationId, { throwOnReadError: true }))!;
}

/** The chat files a task replaces and reads, and how many bytes of the log it reads. */
async function diskWork(conversationId: string, task: () => Promise<unknown>) {
  const work = { written: [] as string[], opened: [] as string[], logBytesRead: 0 };
  const isChatFile = (file: string) => file.startsWith(conversationStateFiles()) || file.startsWith(conversationMessageFiles(conversationId));
  const rename = fs.rename.bind(fs), open = fs.open.bind(fs), readFile = fs.readFile.bind(fs);
  const spies = [
    jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      await rename(from, to);
      if (isChatFile(String(to))) work.written.push(String(to));
    }),
    jest.spyOn(fs, 'readFile').mockImplementation((async (...args: Parameters<typeof fs.readFile>) => {
      if (isChatFile(String(args[0]))) work.opened.push(String(args[0]));
      return readFile(...args);
    }) as never),
    jest.spyOn(fs, 'open').mockImplementation(async (file, flags, mode) => {
      const handle = await open(file, flags, mode);
      if (isChatFile(String(file)) && (!flags || typeof flags === 'number')) work.opened.push(String(file));
      if (String(file) === conversationLogFile(conversationId)) {
        const read = handle.read.bind(handle) as (...args: unknown[]) => Promise<{ bytesRead: number }>;
        handle.read = (async (...args: unknown[]) => {
          const result = await read(...args);
          work.logBytesRead += result.bytesRead;
          return result;
        }) as never;
      }
      return handle;
    }),
  ];
  try { await task(); } finally { spies.forEach(spy => spy.mockRestore()); }
  return work;
}
const inMessageFolder = (files: readonly string[], conversationId: string) =>
  files.filter(file => file.startsWith(conversationMessageFiles(conversationId)));

beforeAll(keepLogsNextToChats);

describe('the files a chat is saved in', () => {
  it('writes only the last message file and the state when a message is added', async () => {
    const state = newChat('tail');
    await addAndSave(state, manySay(0, 201));
    const first = (await savedFile('tail')).messageSegments!;
    expect(first.map(segment => segment.count)).toEqual([200, 1]);

    const { written } = await diskWork('tail', () => addAndSave(state, [says('m-201')]));
    const second = (await savedFile('tail')).messageSegments!;
    expect(second.map(segment => segment.count)).toEqual([200, 2]);
    expect(second[0].file).toBe(first[0].file);
    expect(written).toHaveLength(2);
    expect(path.basename(written[0])).toBe(second[1].file);
    expect(written[1]).toBe(conversationStateFile('tail'));
    expect((await messageFiles('tail')).sort()).toEqual(second.map(segment => segment.file).sort());
  });

  it('writes only the file with the changed message when an old one is edited', async () => {
    const state = newChat('edited');
    await addAndSave(state, manySay(0, 600));
    const before = (await savedFile('edited')).messageSegments!;
    state.messages[250] = says('m-250', 'better');
    await appendRawForState(state, [{ type: 'message', message: state.messages[250] }]);
    const { written } = await diskWork('edited', () => saveChat(state));

    const after = (await savedFile('edited')).messageSegments!;
    expect(after.map(segment => segment.count)).toEqual([200, 200, 200]);
    expect([after[0].file, after[2].file]).toEqual([before[0].file, before[2].file]);
    expect(written).toHaveLength(2);
    expect((await opened('edited')).messages[250].content).toBe('better');
  });

  it('takes a saved message only as a new object, never changed in place', async () => {
    const state = newChat('in-place');
    const parts = [{ type: 'text', text: 'before' }];
    await addAndSave(state, [{ id: 'one', role: 'user', content: parts, timestamp: 1 } as FlujoChatMessage]);
    expect(() => { parts[0].text = 'changed'; }).toThrow(TypeError);
    state.messages[0] = says('one', 'after');
    await saveChat(state);
    expect((await opened('in-place')).messages).toEqual([says('one', 'after')]);
  });

  it('gives a message larger than a file its own file, and keeps the others under 1 MB', async () => {
    const state = newChat('large');
    await addAndSave(state, [says('small'), says('huge', 'x'.repeat(3_000_000)),
      ...Array.from({ length: 5 }, (_, index) => says(`big-${index}`, 'y'.repeat(400_000)))]);
    const saved = await savedFile('large');
    expect(saved.messageSegments!.map(segment => segment.count)).toEqual([1, 1, 2, 2, 1]);
    expect(ids((await opened('large')).messages)).toEqual(ids(state.messages));
  });

  it('removes a message file that a crash left behind with the next save', async () => {
    const state = newChat('leftover');
    await addAndSave(state, [says('one')]);
    const orphan = path.join(conversationMessageFiles('leftover'), '9-00000000-0000-4000-8000-000000000000.json');
    await fs.writeFile(orphan, JSON.stringify([says('orphan')]));
    expect(ids((await opened('leftover')).messages)).toEqual(['one']);
    await addAndSave(state, [says('two')]);
    await expect(fs.stat(orphan)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('fills the gap from the log when a message file is gone', async () => {
    const state = newChat('gap');
    await addAndSave(state, manySay(0, 600));
    const { messageSegments } = await savedFile('gap');
    await fs.unlink(path.join(conversationMessageFiles('gap'), messageSegments![1].file));

    const page = await readConversationPage('gap', { limit: 3, before: 'm-300' });
    expect(ids(page!.messages)).toEqual(range(297, 300));
    const healed = await opened('gap');
    expect(ids(healed.messages)).toEqual(range(0, 600));
    await saveChat(healed);
    expect(await messageFiles('gap')).toHaveLength(3);
  });

  it('leaves no file behind when the disk is full, however often it is tried', async () => {
    pausesAreOverAtOnce();
    const state = newChat('full-disk');
    await addAndSave(state, manySay(0, 250));
    const before = await messageFiles('full-disk');
    const rename = fs.rename.bind(fs);
    const full = jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(to) === conversationStateFile('full-disk')) throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
      return rename(from, to);
    });
    try {
      for (const id of ['m-250', 'm-251', 'm-252']) {
        await expect(addAndSave(state, [says(id)])).rejects.toMatchObject({ cause: { code: 'ENOSPC' } });
        expect((await messageFiles('full-disk')).sort()).toEqual([...before].sort());
      }
    } finally { full.mockRestore(); }
    expect(ids((await opened('full-disk')).messages)).toEqual(range(0, 253));
    await saveChat(state);
    expect(ids((await opened('full-disk')).messages)).toEqual(range(0, 253));
  }, 60_000);

  it('makes no copy of a damaged message file, however often it is read', async () => {
    await addAndSave(newChat('damaged'), manySay(0, 250));
    const { messageSegments } = await savedFile('damaged');
    await fs.writeFile(path.join(conversationMessageFiles('damaged'), messageSegments![0].file), '[{"id":');
    expect(ids((await opened('damaged')).messages)).toEqual(range(0, 250));
    expect(ids((await opened('damaged')).messages)).toEqual(range(0, 250));
    expect(await messageFiles('damaged')).toHaveLength(2);
  });

  it('keeps what a chat is known to hold while its log cannot be read', async () => {
    const state = newChat('log-in-use');
    await addAndSave(state, manySay(0, 3));
    await appendRawForState(state, [{ type: 'message', message: says('logged-only') }]);
    const open = fs.open.bind(fs);
    const inUse = jest.spyOn(fs, 'open').mockImplementation(async (file, ...rest) => {
      if (String(file) === conversationLogFile('log-in-use')) throw Object.assign(new Error('access denied'), { code: 'EACCES' });
      return open(file, ...rest);
    });
    const seen = await opened('log-in-use');
    inUse.mockRestore();
    expect(ids(seen.messages)).toEqual(range(0, 3));
    await saveChat(seen);
    expect((await savedFile('log-in-use')).messageSegments).toHaveLength(1);
    expect(ids((await opened('log-in-use')).messages)).toEqual([...range(0, 3), 'logged-only']);
  }, 60_000);

  it('keeps the text that is still being written out of the file', async () => {
    const state = newChat('writing');
    state.openMessage = { id: 'answer', role: 'assistant', content: 'Still wri', timestamp: 2 };
    await addAndSave(state, [says('question')]);
    expect(await savedFile('writing')).not.toHaveProperty('openMessage');
  });
});

describe('what a chat shows and what its AI is given', () => {
  it('keeps nested steps, origins, changed files and left out messages through a restart', async () => {
    const state = newChat('shown');
    await appendRawForState(state, [{ type: 'message', message: says('question'), messageOrigin: 'input' }]);
    state.messages.push(says('question'));
    await appendRawForState(state, [{ type: 'message', message: says('step', 'nested', 'assistant'), depth: 1 }]);
    const answer = { ...says('answer', 'done', 'assistant'), processNodeId: 'node' } as FlujoChatMessage;
    state.messages.push({ id: 'prompt', role: 'system', content: 'be kind', timestamp: 1 } as FlujoChatMessage, answer);
    await appendRawForState(state, [
      { type: 'message', message: answer },
      { type: 'node:changed-files', node: { nodeId: 'node' }, changedFiles: [{ path: 'a.txt', status: 'added' }] } as never,
    ]);
    state.messages.shift();
    await appendRawForState(state, [{ type: 'message:removed', messageId: 'question' }]);
    await saveChat(state);

    const expected = [
      { id: 'question', executionOrigin: 'input' },
      { id: 'step', depth: 1 },
      { id: 'answer', changedFiles: [{ path: 'a.txt', status: 'added' }] },
    ];
    await restartFlujo('shown');
    const page = await readConversationPage('shown', { limit: 10 });
    expect(page!.messages).toMatchObject(expected);
    expect(page!.messages.every(message => !('outOfContext' in message))).toBe(true);
    const again = await opened('shown');
    expect(ids(again.messages)).toEqual(['prompt', 'answer']);
    expect(shownMessages(again)).toMatchObject(expected);
  });

  it('says of the turns a page cuts the same as the whole chat does, and reads nothing else of a long turn', async () => {
    const works = (id: string, index: number) => ({
      ...says(id, 'ok', 'assistant'),
      tool_calls: [{ id: `call-${id}`, type: 'function', function: { name: 'edit', arguments: '{}' } }],
      ...(index % 7 ? {} : { changedFiles: [{ path: `file-${index % 21}`, status: 'modified' }] }),
    }) as FlujoChatMessage;
    const talk = range(0, 1_500).map((id, index) => index === 30 || index === 1_100 ? says(id) : works(id, index));
    talk[1_098] = { ...says('m-1098'), injected: true };
    await addAndSave(newChat('turns'), talk);
    await restartFlujo('turns');
    for (const query of [{ limit: 5 }, { limit: 1_500 }, ...[1, 20, 31, 199, 200, 201, 700, 1_000, 1_099, 1_100, 1_101, 1_499]
      .flatMap(index => [{ limit: 5, before: `m-${index}` }, { limit: 5, after: `m-${index - 1}` }])]) {
      const page = (await readConversationPage('turns', query))!;
      expect(page.source).toBe('durable-log');
      expect(page).toMatchObject(pageConversationMessages(talk, query));
    }
    const work = await diskWork('turns', async () => {
      expect((await readConversationPage('turns', { limit: 5, before: 'm-1000' }))!.begin).toMatchObject({ id: 'm-30', steps: 964 });
    });
    expect(inMessageFolder(work.opened, 'turns').length).toBeLessThanOrEqual(3);
  });

  it('names the newest message that tells how full the memory of the AI is, on the last page only', async () => {
    const state = newChat('usage');
    const usage = { ...says('told', 'ok', 'assistant'), usage: { promptTokens: 10, completionTokens: 1, totalTokens: 11 } } as FlujoChatMessage;
    await addAndSave(state, [usage, ...manySay(0, 300)]);
    await restartFlujo('usage');
    const work = await diskWork('usage', async () => {
      expect((await readConversationPage('usage', { limit: 5 }))!.contextUsage?.id).toBe('told');
    });
    expect(inMessageFolder(work.opened, 'usage')).toHaveLength(2);
    expect((await readConversationPage('usage', { limit: 5, before: 'm-20' }))!.contextUsage).toBeUndefined();
  });
});

describe('a chat of 100,000 messages', () => {
  const id = 'endless', count = 100_000;
  beforeAll(async () => { await addAndSave(newChat(id), manySay(0, count)); }, 120_000);

  it('opens its last page from at most two message files, and reads nothing old of the log', async () => {
    await restartFlujo(id);
    const work = await diskWork(id, async () => {
      const page = await readConversationPage(id, { limit: 200 });
      expect(page).toMatchObject({ totalCount: count, hasMoreBefore: true, hasMoreAfter: false });
      expect(ids(page!.messages)).toEqual(range(count - 200, count));
    });
    expect(inMessageFolder(work.opened, id).length).toBeLessThanOrEqual(2);
    expect(work.logBytesRead).toBeLessThan(1024);
  }, 60_000);

  it('says whose chat it is and how it is set up without opening its messages', async () => {
    const id = 'whose';
    await addAndSave({ ...newChat(id), flowId: 'agent-1' }, manySay(0, 1_000));
    await restartFlujo(id);
    const work = await diskWork(id, async () => {
      expect(await loadConversationMetadataReadOnly(id)).toMatchObject({ conversationId: id, flowId: 'agent-1' });
    });
    expect(inMessageFolder(work.opened, id)).toEqual([]);
    expect(work).toMatchObject({ written: [], logBytesRead: 0 });
    expect(await loadConversationMetadataReadOnly('nobody')).toBeUndefined();
  });

  it('opens a page around any message from a few files', async () => {
    await restartFlujo(id);
    const work = await diskWork(id, async () => {
      const page = await readConversationPage(id, { limit: 200, around: 'm-54321' });
      expect(page!.messages.some(message => message.id === 'm-54321')).toBe(true);
    });
    expect(inMessageFolder(work.opened, id).length).toBeLessThanOrEqual(4);
  }, 60_000);

  it('saves one more message with at most two files and under 2 MB, and opens whole after a restart', async () => {
    const state = await opened(id);
    expect(state.messages).toHaveLength(count);
    const { written } = await diskWork(id, () => addAndSave(state, [says('one-more')]));
    expect(written.length).toBeLessThanOrEqual(2);
    const sizes = await Promise.all(written.map(async file => (await fs.stat(file)).size));
    expect(sizes.reduce((sum, size) => sum + size, 0)).toBeLessThan(2 * 1024 * 1024);

    const again = await opened(id);
    expect(again.messages).toHaveLength(count + 1);
    expect(again.messages.at(-1)!.id).toBe('one-more');
  }, 120_000);

  it('continues after a crash with only the last lines of its log', async () => {
    const state = await opened(id);
    await appendRawForState(state, [{ type: 'message', message: says('logged-only') }]);
    await restartFlujo(id);
    const work = await diskWork(id, async () => {
      expect((await loadConversationState(id))!.messages.at(-1)!.id).toBe('logged-only');
    });
    expect(work.logBytesRead).toBeLessThan(2048);
  }, 120_000);
});

describe('chats of FLUJO 3.51.4 and older', () => {
  it('opens a chat in one piece, and changes its shape when it is saved next', async () => {
    const old = newChat('from-old', [says('one'), says('two')]);
    await appendRawForState(newChat('from-old'), old.messages.map(message => ({ type: 'message', message })));
    await fs.writeFile(conversationStateFile('from-old'), JSON.stringify(old));

    expect(ids((await readConversationPage('from-old', { limit: 1 }))!.messages)).toEqual(['two']);
    const state = await opened('from-old');
    expect(ids(state.messages)).toEqual(['one', 'two']);
    expect(await savedFile('from-old')).not.toHaveProperty('messageSegments');
    await addAndSave(state, [says('three')]);
    expect(await savedFile('from-old')).toMatchObject({ messages: [], messageSegments: [{ count: 3 }] });
    expect(ids((await opened('from-old')).messages)).toEqual(['one', 'two', 'three']);
  });

  it('leaves the whole chat in the log, which is all they read when the file names no messages', async () => {
    const state = newChat('back-to-old');
    await addAndSave(state, [says('one'), says('two')]);
    expect((await savedFile('back-to-old')).messages).toEqual([]);
    expect((await readConversationLog('back-to-old'))!.flatMap(event => event.type === 'message' ? [event.message.id] : []))
      .toEqual(['one', 'two']);
  });

  it('keeps a chat in one piece while its log does not hold all of it', async () => {
    const state = newChat('no-log', [says('one')]);
    await saveChat(state);
    expect(ids((await savedFile('no-log')).messages)).toEqual(['one']);
    state.messages.push(says('two'));
    await appendRawForState(state, [{ type: 'message', message: says('two') }]);
    await saveChat(state);
    expect(ids((await savedFile('no-log')).messages)).toEqual(['one', 'two']);
    expect(ids((await opened('no-log')).messages)).toEqual(['one', 'two']);
  });

  it('believes the messages an older FLUJO wrote into the file over the message files it did not know', async () => {
    const state = newChat('there-and-back');
    await addAndSave(state, [says('one')]);
    const saved = await savedFile('there-and-back');
    const later = [says('one'), says('two')];
    await appendRawForState(newChat('there-and-back'), [{ type: 'message', message: later[1] }]);
    await fs.writeFile(conversationStateFile('there-and-back'), JSON.stringify({ ...saved, messages: later }));

    const back = await opened('there-and-back');
    expect(ids(back.messages)).toEqual(['one', 'two']);
    await saveChat(back);
    expect(await savedFile('there-and-back')).toMatchObject({ messages: [], messageSegments: [{ count: 2 }] });
    expect(await messageFiles('there-and-back')).toHaveLength(1);
  });
});

describe('chats that move', () => {
  it('gives a chat in one piece, and takes one without a log', async () => {
    const state = newChat('portable');
    await addAndSave(state, manySay(0, 250));
    await appendRawForState(state, [{ type: 'message', message: says('step'), depth: 1 }]);
    await saveChat(state);
    const inOnePiece = await portableConversation('portable', await savedFile('portable'),
      file => fs.readFile(path.join(getWorkspaceDataDir(), file)));
    expect(ids(inOnePiece.messages as FlujoChatMessage[])).toEqual(range(0, 250));
    expect(inOnePiece).not.toHaveProperty('messageSegments');
    expect(inOnePiece).not.toHaveProperty('coveredLogPosition');

    await restoreConversationFile('elsewhere', { ...inOnePiece, conversationId: 'elsewhere' });
    const restored = await opened('elsewhere');
    expect(ids(restored.messages)).toEqual(range(0, 250));
    await addAndSave(restored, [says('next')]);
    expect(ids((await opened('elsewhere')).messages)).toEqual([...range(0, 250), 'next']);
  });

  it('reads a chat as a whole, and its messages in either direction', async () => {
    await addAndSave(newChat('listed'), manySay(0, 250));
    const saved = (await loadConversationFileMetadata<SharedState>('listed'))!;
    const whole = await wholeConversation('listed', saved);
    expect(whole).toMatchObject({ complete: true, item: { conversationId: 'listed' } });
    expect(whole.item.messages).toHaveLength(250);

    const read = async (order: 'forwards' | 'backwards') => {
      const groups: string[][] = [];
      for await (const messages of savedConversationMessages('listed', saved, order)) groups.push(ids(messages));
      return groups;
    };
    expect(await read('forwards')).toEqual([range(0, 200), range(200, 250)]);
    expect(await read('backwards')).toEqual([range(200, 250), range(0, 200)]);
  });

  it('says so when a page is asked for around a message that is not there', async () => {
    await addAndSave(newChat('anchor'), [says('one')]);
    const saved = (await loadConversationFileMetadata<SharedState>('anchor'))!;
    await expect(readConversationMessagePage('anchor', saved, { limit: 5, around: 'nobody' })).rejects.toThrow('nobody');
  });

  it('gives the default for a chat that does not exist', async () => {
    expect(await loadConversationFile('nowhere', null)).toBeNull();
    expect(await readConversationPage('nowhere', { limit: 5 })).toBeUndefined();
  });
});
