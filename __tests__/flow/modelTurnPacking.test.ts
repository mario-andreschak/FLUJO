import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import type { FlujoChatMessage } from '@/shared/types/chat';
import {
  _setModelTurnArchiveDirForTests, archiveModelDispatch, deleteModelTurnArchive, readModelTurnMedia, readModelTurnSnapshot,
  readModelTurnSnapshotResponse, updateModelDispatchOutcome,
} from '@/backend/execution/flow/modelTurnArchive';
import { packModelTurns } from '@/backend/execution/flow/modelTurnPacking';
import { archivedTexts, forgetTurns, packingLooks } from '@/backend/execution/flow/modelTurnStore';
import { withWorkspaceRecoveryCapture, workspaceMutationStatus } from '@/backend/services/workspace/workspaceMutationGate';
import { runWithWorkspace } from '@/utils/workspace';
import { waitUntil } from '../helpers/waitFor';
import { archivedIds } from './fixtures/archivedTurns';
import { writeFormerTurn, type FormerDispatch } from './fixtures/formerModelTurnArchive';

const DAY = 24 * 60 * 60_000;
const pictureOf = (name: string) => `data:image/png;base64,${Buffer.from(`the picture ${name}`).toString('base64')}`;
const messagesOf = (count: number): FlujoChatMessage[] => Array.from({ length: count }, (_, index) => ({
  id: `message-${index}`, role: index % 2 ? 'assistant' : 'user', timestamp: index,
  content: index % 5 ? `Answer number ${index}. `.repeat(index + 1) : [{ type: 'image_url', image_url: { url: pictureOf(String(index)) } }],
} as FlujoChatMessage));

describe('packing the archived requests of a chat', () => {
  let root: string, chat: string;
  let previousDir: string | undefined;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-turn-packing-'));
    chat = path.join(root, 'chat');
    previousDir = _setModelTurnArchiveDirForTests(root);
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    _setModelTurnArchiveDirForTests(previousDir);
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const dispatch = (count: number) => {
    const canonicalMessages = messagesOf(count), wire = canonicalMessages.map(({ role, content }) => ({ role, content })) as never;
    return { conversationId: 'chat', nodeId: 'node', modelId: 'model', modelName: 'Model', adapter: 'openai', operation: 'create', attempt: 1,
      canonicalMessages, genericWire: wire, sdkRequest: { model: 'model', messages: wire } };
  };
  const former = (id: string, count: number, outcome?: FormerDispatch['outcome']): FormerDispatch => ({ ...dispatch(count), id, timestamp: count, outcome });
  const textOf = async (id: string) => new Response(await readModelTurnSnapshotResponse('chat', id)).text();
  const filesIn = async (folder = chat) => (await fs.readdir(folder, { recursive: true, withFileTypes: true }))
    .filter(file => file.isFile()).map(file => path.relative(folder, path.join(file.parentPath, file.name)).replaceAll('\\', '/')).sort();
  const age = async (days = 2, only: (file: string) => boolean = () => true) => {
    const then = new Date(Date.now() - days * DAY);
    const unfinished = (await fs.readdir(chat)).filter(file => file.startsWith('packing-'));
    for (const file of [...await filesIn(), ...unfinished]) if (only(file)) await fs.utimes(path.join(chat, file), then, then);
  };
  const sizeOf = async () => (await Promise.all((await filesIn()).map(file => fs.stat(path.join(chat, file))))).reduce((sum, { size }) => sum + size, 0);
  /** A long chat that was archived in every former way and then in today's. */
  const longChat = async (oldOnes = 12, all = 20) => {
    const ids = [];
    for (let count = 1; count <= oldOnes; count++) {
      ids.push(`old-${count}`);
      await writeFormerTurn(root, former(`old-${count}`, count, count % 3 ? 'completed' : undefined), count % 2 ? 2 : 1, count > 8);
    }
    for (let count = oldOnes + 1; count <= all; count++) {
      const { id } = await archiveModelDispatch(dispatch(count));
      if (count % 3) await updateModelDispatchOutcome('chat', id, count % 2 ? 'completed' : 'error');
      ids.push(id);
    }
    if (oldOnes > 2) await updateModelDispatchOutcome('chat', 'old-3', 'cancelled');
    return new Map(await Promise.all(ids.map(async id => [id, await textOf(id)] as const)));
  };
  /** Old requests are taken over at once. The pack is made some time later, when nobody writes to the chat. */
  const packLater = async () => {
    for (let sweep = 0; sweep < 2; sweep++) {
      await age();
      await packModelTurns();
    }
  };
  const oldFiles = async () => (await filesIn()).filter(file => file.endsWith('.gz'));
  const withoutMedia = async () => (await filesIn()).filter(file => !file.startsWith('media/'));
  const expectAll = async (texts: ReadonlyMap<string, string>) => {
    forgetTurns(chat);
    for (const [id, text] of texts) expect(await textOf(id)).toBe(text);
  };

  it('puts a finished chat into one small file that gives back every request, however it was archived', async () => {
    const texts = await longChat(), before = await sizeOf();
    await fs.mkdir(path.join(chat, 'canonical'));
    await fs.writeFile(path.join(chat, 'canonical', 'page.json.gz'), 'a page that nothing reads');
    expect(await oldFiles()).toHaveLength(13);
    await packLater();
    expect(await withoutMedia()).toEqual(['turns.pack']);
    expect(await sizeOf()).toBeLessThan(before / 3);
    await expectAll(texts);
    expect(await archivedIds(chat)).toHaveLength(texts.size);

    const { media } = (await readModelTurnSnapshot('chat', 'old-7'))!;
    const picture = await readModelTurnMedia('chat', 'old-7', media[1].id);
    expect(await new Response(picture!.bytes).text()).toBe('the picture 5');
  });

  it('goes on in a packed chat, and packs again only once enough is new', async () => {
    const texts = await longChat();
    await packLater();
    const packed = await fs.readFile(path.join(chat, 'turns.pack'));
    const { id } = await archiveModelDispatch(dispatch(20));
    const added = (await fs.stat(path.join(chat, 'turns.log'))).size;
    expect(added).toBeLessThan(packed.length / 4);
    await age();
    await packModelTurns();
    expect(await fs.readFile(path.join(chat, 'turns.pack'))).toEqual(packed);
    texts.set(id, await textOf(id));

    for (let count = 21; count <= 40; count++) {
      const { id: next } = await archiveModelDispatch(dispatch(count));
      texts.set(next, await textOf(next));
    }
    await age();
    await packModelTurns();
    expect(await withoutMedia()).toEqual(['turns.pack']);
    await expectAll(texts);
  });

  it('looks at a packed chat again only after a request was added', async () => {
    await longChat();
    await packLater();
    const looks = jest.spyOn(fs, 'readdir');
    const looksAtChat = () => looks.mock.calls.filter(([folder]) => folder === chat).length;
    await packModelTurns();
    expect(looksAtChat()).toBe(0);

    await archiveModelDispatch(dispatch(21));
    await packModelTurns();
    expect(looksAtChat()).toBeGreaterThan(0);
  });

  it('does not pack a chat that is at work', async () => {
    await longChat(0, 4);
    const before = await filesIn();
    await packModelTurns();
    expect(await filesIn()).toEqual(before);
    await packLater();
    expect(await withoutMedia()).toEqual(['turns.pack']);
  });

  /** Does something at the moment when the building of a pack begins, which goes on once that is done or far enough. */
  const whenPackingBegins = <T>(task: () => Promise<T>, isFarEnough?: () => boolean): Promise<T> => {
    const make = fs.mkdir.bind(fs);
    let begin!: () => void;
    const done = new Promise<void>(resolve => { begin = resolve; }).then(task);
    jest.spyOn(fs, 'mkdir').mockImplementation(async (folder, options) => {
      const made = await make(folder, options);
      if (path.basename(String(folder)).startsWith('packing-')) {
        begin();
        await (isFarEnough ? waitUntil(isFarEnough, { waitingFor: 'the other work to begin' }) : done);
      }
      return made;
    });
    return done;
  };

  it('stops at once when the chat goes on while it is being packed', async () => {
    const texts = await longChat(0, 20);
    await age();
    const added = whenPackingBegins(() => archiveModelDispatch(dispatch(2)));
    const remove = fs.rm.bind(fs);
    let packedInVain: number | undefined;
    jest.spyOn(fs, 'rm').mockImplementation(async (file, options) => {
      if (path.basename(String(file)).startsWith('packing-')) packedInVain = (await fs.stat(path.join(String(file), 'turns.log'))).size;
      await remove(file, options);
    });
    await packModelTurns();
    const { id } = await added;
    expect(packedInVain).toBe(0);
    expect(await withoutMedia()).toEqual(['turns.log']);
    texts.set(id, await textOf(id));
    await expectAll(texts);
  });

  it('leaves nothing of a chat that is deleted while it is being packed', async () => {
    await longChat(0, 20);
    await age();
    const deleted = whenPackingBegins(() => deleteModelTurnArchive('chat'));
    await packModelTurns();
    await deleted;
    expect(await fs.readdir(root)).toEqual([]);
  });

  it('lets a backup and other chats have their turn between two steps', async () => {
    const texts = await longChat(30, 30);
    await age();
    const takingOver = packModelTurns();
    await waitUntil(async () => (await oldFiles()).length < 30, { waitingFor: 'the first old request to be taken over' });
    const left = await withWorkspaceRecoveryCapture(async () => {
      const before = await filesIn();
      await expectAll(texts);
      expect(await filesIn()).toEqual(before);
      return before.filter(file => file.endsWith('.gz')).length;
    });
    expect(left).toBeGreaterThan(0);
    await archiveModelDispatch({ ...dispatch(3), conversationId: 'other' });
    expect((await oldFiles()).length).toBeGreaterThan(0);
    await takingOver;

    await age();
    const backup = whenPackingBegins(() => withWorkspaceRecoveryCapture(() => filesIn()), () => workspaceMutationStatus().blocked);
    await packModelTurns();
    expect((await backup).filter(file => file.startsWith('turns.'))).toEqual(['turns.log']);
    expect(await withoutMedia()).toEqual(['turns.pack']);
    await expectAll(texts);
  }, 60_000);

  it('keeps every request when it is stopped at any step, and finishes the rest later', async () => {
    const texts = await longChat(3, 5);
    await age();
    const original = path.join(root, 'original');
    await fs.cp(chat, original, { recursive: true, preserveTimestamps: true });
    const { open, rename, rm } = fs;
    for (let stopAt = 1, stopped = true; stopped; stopAt++) {
      await fs.rm(chat, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      await fs.cp(original, chat, { recursive: true, preserveTimestamps: true });
      forgetTurns(chat);
      packingLooks.clear();
      let step = 0;
      stopped = false;
      const orStop = <T extends unknown[], R>(task: (...args: T) => Promise<R>) => async (...args: T) => {
        if (++step >= stopAt) {
          stopped = true;
          throw Object.assign(new Error('The computer went off.'), { code: 'EIO' });
        }
        return task(...args);
      };
      for (let sweep = 0; sweep < 2; sweep++) {
        jest.spyOn(fs, 'open').mockImplementation(orStop(open));
        jest.spyOn(fs, 'rename').mockImplementation(orStop(rename));
        jest.spyOn(fs, 'rm').mockImplementation(orStop(rm));
        await packModelTurns();
        jest.restoreAllMocks();
        await age();
      }
      await expectAll(texts);

      await packLater();
      await expectAll(texts);
      expect(await withoutMedia()).toEqual(['turns.pack']);
    }
  }, 240_000);

  it('goes on with the other old requests when one file cannot be removed, and removes it another time', async () => {
    const texts = await longChat();
    await age();
    const remove = fs.rm.bind(fs);
    jest.spyOn(fs, 'rm').mockImplementation(async (file, options) => {
      if (String(file).endsWith('old-4.json.gz')) throw Object.assign(new Error('A scanner reads it.'), { code: 'EBUSY' });
      await remove(file, options);
    });
    await packModelTurns();
    expect(await oldFiles()).toEqual(['old-4.json.gz']);
    await expectAll(texts);
    jest.restoreAllMocks();
    await packLater();
    expect(await withoutMedia()).toEqual(['turns.pack']);
    await expectAll(texts);
  });

  it('loses nothing when another FLUJO works on the same chat at the same moment', async () => {
    const texts = await longChat();
    // Another workspace has a queue of its own, as another process has.
    const packThere = () => runWithWorkspace('another', packModelTurns);
    await age();
    await Promise.all([packModelTurns(), packThere()]);
    expect(await oldFiles()).toEqual([]);
    await expectAll(texts);

    await age();
    // The other one begins its pack right before this one puts its own in place, and is closed in the middle of it.
    const { mkdir, open, rename } = fs;
    let begun = 0, isWriting = false, begin!: () => void;
    const there = new Promise<void>(resolve => { begin = resolve; }).then(packThere);
    jest.spyOn(fs, 'mkdir').mockImplementation(async (folder, options) => {
      const made = await mkdir(folder, options);
      if (path.basename(String(folder)).startsWith('packing-')) begun++;
      return made;
    });
    jest.spyOn(fs, 'open').mockImplementation(async (...args) => {
      const file = await open(...args);
      if (begun === 2 && String(args[0]).includes('packing-')) {
        isWriting = true;
        file.appendFile = async () => { throw Object.assign(new Error('It was closed.'), { code: 'EIO' }); };
      }
      return file;
    });
    jest.spyOn(fs, 'rename').mockImplementationOnce(async (from, to) => {
      begin();
      await waitUntil(() => isWriting, { waitingFor: 'the other FLUJO to begin its pack' });
      await rename(from, to);
    });
    await Promise.all([packModelTurns(), there]);
    jest.restoreAllMocks();
    expect(await withoutMedia()).toEqual(['turns.pack']);
    await expectAll(texts);
  });

  it('removes what a packing that ended early left behind, but not one that may still be at work', async () => {
    await longChat(0, 2);
    for (const folder of ['packing-old', 'packing-new']) {
      await fs.mkdir(path.join(chat, folder));
      await fs.writeFile(path.join(chat, folder, 'turns.log'), 'half');
    }
    await fs.utimes(path.join(chat, 'packing-old'), 0, 0);
    await packModelTurns();
    expect(await withoutMedia()).toEqual(['packing-new/turns.log', 'turns.log']);
  });

  it('packs all that can be read when a part of the log is damaged', async () => {
    const texts = await longChat(0, 3);
    const log = path.join(chat, 'turns.log'), whole = (await fs.readFile(log)).length;
    const { id } = await archiveModelDispatch({ ...dispatch(1), sdkRequest: { text: 'only here '.repeat(500) } });
    const { length: size } = await fs.readFile(log);
    await archiveModelDispatch(dispatch(3));
    const bytes = await fs.readFile(log);
    bytes.fill(0, size - 20, size);
    await fs.writeFile(log, bytes);
    expect(size).toBeGreaterThan(whole);
    forgetTurns(chat);
    await fs.writeFile(path.join(chat, 'media', 'f'.repeat(64)), 'perhaps the damaged request has this picture');
    await age();
    await packModelTurns();
    expect(await withoutMedia()).toEqual(['turns.pack']);
    expect(await filesIn()).toContain(`media/${'f'.repeat(64)}`);
    await expectAll(texts);
    await expect(textOf(id)).rejects.toThrow('is missing');
  });

  it('finds the texts of an old request that is taken over while somebody searches', async () => {
    await writeFormerTurn(root, former('old', 3), 2);
    await packModelTurns();
    expect(await oldFiles()).toEqual([]);
    let found = '';
    for await (const text of archivedTexts(path.join(chat, 'old.v2.json.gz'))) found += text;
    expect(found).toContain('Answer number 2.');
  });

  it('leaves an old request that is damaged as it is, and packs the others', async () => {
    await writeFormerTurn(root, former('good', 6, 'completed'), 2);
    const text = await textOf('good');
    const damaged = gzipSync('{"version":2,"entry":{"id":"damaged"').subarray(0, 30);
    await fs.writeFile(path.join(chat, 'damaged.v2.json.gz'), damaged);
    await fs.writeFile(path.join(chat, 'media', 'f'.repeat(64)), 'perhaps the damaged request has this picture');
    await packLater();
    expect(await withoutMedia()).toEqual(['damaged.v2.json.gz', 'turns.pack']);
    expect(await fs.readFile(path.join(chat, 'damaged.v2.json.gz'))).toEqual(damaged);
    expect(await filesIn()).toContain(`media/${'f'.repeat(64)}`);
    expect(await textOf('good')).toBe(text);
    const packed = await fs.stat(path.join(chat, 'turns.pack'));
    await packModelTurns();
    expect((await fs.stat(path.join(chat, 'turns.pack'))).ino).toBe(packed.ino);
  });

  it('removes only what no request names and nobody wrote for a day', async () => {
    await longChat();
    const used = (await filesIn()).filter(file => file.startsWith('media/'));
    const unused = path.join(chat, 'media', 'a'.repeat(64)), fresh = path.join(chat, 'media', 'b'.repeat(64)), unfinished = path.join(chat, 'media', 'left.tmp');
    for (const file of [unused, fresh, unfinished]) await fs.writeFile(file, 'of no request');
    await age();
    await packModelTurns();
    await age();
    await fs.utimes(fresh, new Date(), new Date());
    await packModelTurns();
    expect((await filesIn()).filter(file => file.startsWith('media/'))).toEqual([...used, `media/${'b'.repeat(64)}`].sort());
  });
});
