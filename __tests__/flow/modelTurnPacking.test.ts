import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import type { FlujoChatMessage } from '@/shared/types/chat';
import {
  _setModelTurnArchiveDirForTests, archiveModelDispatch, readModelTurnMedia, readModelTurnSnapshot, readModelTurnSnapshotResponse, updateModelDispatchOutcome,
} from '@/backend/execution/flow/modelTurnArchive';
import { packModelTurns } from '@/backend/execution/flow/modelTurnPacking';
import { forgetTurns } from '@/backend/execution/flow/modelTurnStore';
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
    await fs.rm(root, { recursive: true, force: true });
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
    for (const file of await filesIn()) if (only(file)) await fs.utimes(path.join(chat, file), then, then);
  };
  const sizeOf = async () => (await Promise.all((await filesIn()).map(file => fs.stat(path.join(chat, file))))).reduce((sum, { size }) => sum + size, 0);
  /** A long chat that was archived in every former way and then in today's. */
  const longChat = async () => {
    for (let count = 1; count <= 12; count++) await writeFormerTurn(root, former(`old-${count}`, count, count % 3 ? 'completed' : undefined), count % 2 ? 2 : 1, count > 8);
    const now = [];
    for (let count = 13; count <= 20; count++) {
      const { id } = await archiveModelDispatch(dispatch(count));
      if (count % 3) await updateModelDispatchOutcome('chat', id, count % 2 ? 'completed' : 'error');
      now.push(id);
    }
    await updateModelDispatchOutcome('chat', 'old-3', 'cancelled');
    const ids = [...Array.from({ length: 12 }, (_, index) => `old-${index + 1}`), ...now];
    return new Map(await Promise.all(ids.map(async id => [id, await textOf(id)] as const)));
  };
  const expectAll = async (texts: ReadonlyMap<string, string>) => {
    forgetTurns(chat);
    for (const [id, text] of texts) expect(await textOf(id)).toBe(text);
  };

  it('puts a finished chat into one small file that gives back every request, however it was archived', async () => {
    const texts = await longChat(), before = await sizeOf();
    await fs.mkdir(path.join(chat, 'canonical'));
    await fs.writeFile(path.join(chat, 'canonical', 'page.json.gz'), 'a page that nothing reads');
    expect((await filesIn()).filter(file => file.endsWith('.gz'))).toHaveLength(13);
    await age();
    await packModelTurns();
    expect((await filesIn()).filter(file => !file.startsWith('media/'))).toEqual(['turns.pack']);
    expect(await sizeOf()).toBeLessThan(before / 3);
    await expectAll(texts);
    expect(await archivedIds(chat)).toHaveLength(texts.size);

    const { media } = (await readModelTurnSnapshot('chat', 'old-7'))!;
    const picture = await readModelTurnMedia('chat', 'old-7', media[1].id);
    expect(await new Response(picture!.bytes).text()).toBe('the picture 5');
  });

  it('goes on in a packed chat, and packs again only once enough is new', async () => {
    const texts = await longChat();
    await age();
    await packModelTurns();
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
    expect((await filesIn()).filter(file => !file.startsWith('media/'))).toEqual(['turns.pack']);
    await expectAll(texts);
  });

  it('leaves a chat alone that somebody wrote to within a day', async () => {
    await longChat();
    await age();
    await updateModelDispatchOutcome('chat', 'old-6', 'error');
    const before = await filesIn();
    await packModelTurns();
    expect(await filesIn()).toEqual(before);
  });

  it('changes nothing when the chat goes on while it is being packed', async () => {
    const texts = await longChat();
    await age();
    const remove = fs.rm.bind(fs);
    let added: string | undefined;
    jest.spyOn(fs, 'rm').mockImplementation(async (file, options) => {
      await remove(file, options);
      if (!added && String(file).endsWith('packing')) added = (await archiveModelDispatch(dispatch(2))).id;
    });
    await packModelTurns();
    expect((await filesIn()).filter(file => file.endsWith('.gz'))).toHaveLength(12);
    expect(await filesIn()).toContain('turns.log');
    expect(await filesIn()).not.toContain('turns.pack');
    texts.set(added!, await textOf(added!));
    await expectAll(texts);
  });

  it('keeps every request when it is stopped at any step', async () => {
    const texts = await longChat();
    await age();
    const original = path.join(root, 'original');
    await fs.cp(chat, original, { recursive: true, preserveTimestamps: true });
    const { rename, rm } = fs;
    for (let stopAt = 1, stopped = true; stopped; stopAt++) {
      await fs.rm(chat, { recursive: true, force: true });
      await fs.cp(original, chat, { recursive: true, preserveTimestamps: true });
      forgetTurns(chat);
      let step = 0;
      stopped = false;
      const orStop = <T extends unknown[]>(task: (...args: T) => Promise<void>) => async (...args: T) => {
        if (++step >= stopAt) {
          stopped = true;
          throw new Error('The computer went off.');
        }
        await task(...args);
      };
      jest.spyOn(fs, 'rename').mockImplementation(orStop(rename));
      jest.spyOn(fs, 'rm').mockImplementation(orStop(rm));
      await packModelTurns();
      jest.restoreAllMocks();
      await expectAll(texts);

      await age(2);
      await packModelTurns();
      await expectAll(texts);
      expect((await filesIn()).filter(file => file.startsWith('packing/'))).toEqual([]);
    }
  }, 120_000);

  it('leaves an old request that is damaged as it is, and packs the others', async () => {
    await writeFormerTurn(root, former('good', 6, 'completed'), 2);
    const text = await textOf('good');
    const damaged = gzipSync('{"version":2,"entry":{"id":"damaged"').subarray(0, 30);
    await fs.writeFile(path.join(chat, 'damaged.v2.json.gz'), damaged);
    await fs.writeFile(path.join(chat, 'media', 'f'.repeat(64)), 'perhaps the damaged request has this picture');
    await age();
    await packModelTurns();
    expect((await filesIn()).filter(file => !file.startsWith('media/'))).toEqual(['damaged.v2.json.gz', 'turns.pack']);
    expect(await fs.readFile(path.join(chat, 'damaged.v2.json.gz'))).toEqual(damaged);
    expect(await filesIn()).toContain(`media/${'f'.repeat(64)}`);
    expect(await textOf('good')).toBe(text);
  });

  it('removes only what no request names and nobody wrote for a day', async () => {
    await longChat();
    const used = (await filesIn()).filter(file => file.startsWith('media/'));
    const unused = path.join(chat, 'media', 'a'.repeat(64)), fresh = path.join(chat, 'media', 'b'.repeat(64)), unfinished = path.join(chat, 'media', 'left.tmp');
    for (const file of [unused, fresh, unfinished]) await fs.writeFile(file, 'of no request');
    await age();
    await fs.utimes(fresh, new Date(), new Date());
    await packModelTurns();
    expect((await filesIn()).filter(file => file.startsWith('media/'))).toEqual([...used, `media/${'b'.repeat(64)}`].sort());
  });
});
