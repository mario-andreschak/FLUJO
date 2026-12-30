const mockUnpacked = jest.fn();
jest.mock('node:zlib', () => {
  const zlib = jest.requireActual<typeof import('node:zlib')>('node:zlib');
  return { ...zlib, zstdDecompress: (...args: Parameters<typeof zlib.zstdDecompress>) => {
    mockUnpacked();
    zlib.zstdDecompress(...args);
  } };
});

import { execFileSync } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';
import { z } from 'zod';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { freezeFinishedMessage } from '@/backend/execution/flow/conversationMessages';
import { withWorkspaceRecoveryCapture, workspaceMutationStatus } from '@/backend/services/workspace/workspaceMutationGate';
import { frameAt, type Frame } from '@/backend/execution/flow/modelTurnFrames';
import { getCurrentWorkspace, normalizeWorkspaceName } from '@/utils/workspace';
import { placeForLargeFiles } from '../helpers/placeForLargeFiles';
import { waitUntil } from '../helpers/waitFor';
import { formerRequest, withPlainMedia, writeFormerTurn } from './fixtures/formerModelTurnArchive';
import {
  _setModelTurnArchiveDirForTests,
  archiveModelDispatch,
  deleteModelTurnArchive,
  readModelTurnMedia,
  readModelTurnSnapshotResponse,
  readModelTurnSnapshot,
  updateModelDispatchOutcome,
} from '@/backend/execution/flow/modelTurnArchive';

const readText = async (conversationId: string, dispatchId: string) =>
  new Response(await readModelTurnSnapshotResponse(conversationId, dispatchId)).text();

const words = ['river', 'lamp', 'quiet', 'seven', 'paper', 'cloud', 'engine', 'north', 'glass', 'winter', 'signal', 'bread'];
/** Text that differs from message to message and compresses like text that people write. */
function wordsOf(seed: number, length: number): string {
  let text = '', state = seed * 2_654_435_761 >>> 0;
  while (text.length < length) {
    state = Math.imul(state ^ state >>> 15, 2_246_822_519) + 1 >>> 0;
    text += `${words[state % words.length]}${state % 977} `;
  }
  return text.slice(0, length);
}
const message = (index: number, length = 200): FlujoChatMessage => freezeFinishedMessage({
  id: `message-${index}`, role: index % 2 ? 'assistant' : 'user', content: wordsOf(index + 1, length), timestamp: index,
} as FlujoChatMessage);
const wireOf = (messages: readonly FlujoChatMessage[]) => messages.map(({ role, content }) => ({ role, content })) as never;

describe('modelTurnArchive', () => {
  let tempDir: string;
  let previousDir: string | undefined;
  const dataDir = process.env.FLUJO_DATA_DIR;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(await placeForLargeFiles(500 * 1024 * 1024), 'flujo-model-turn-'));
    previousDir = _setModelTurnArchiveDirForTests(tempDir);
    process.env.FLUJO_DATA_DIR = path.join(tempDir, 'flujo-data');
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    _setModelTurnArchiveDirForTests(previousDir);
    process.env.FLUJO_DATA_DIR = dataDir;
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const requestOf = (messages: readonly FlujoChatMessage[], conversationId = 'chat', wire = wireOf(messages)) => ({
    conversationId, nodeId: 'model_node', modelId: 'model_test', modelName: 'Test model',
    adapter: 'openai', operation: 'create', attempt: 1,
    canonicalMessages: messages, genericWire: wire, sdkRequest: { model: 'test', messages: wire },
  });
  const bytesOf = async (conversationId = 'chat') => {
    let size = 0;
    for (const file of await fs.readdir(path.join(tempDir, conversationId), { withFileTypes: true })) {
      if (file.isFile()) size += (await fs.stat(path.join(tempDir, conversationId, file.name))).size;
    }
    return size;
  };
  /** As after a restart: what is known comes from the files alone. */
  const forgetAll = () => { (globalThis as { __flujoModelTurnsV1?: Map<string, unknown> }).__flujoModelTurnsV1!.clear(); };

  it('writes only what is new while a chat grows to 100,000 messages in 1,000 answers', async () => {
    const answers = 1_000, messagesAnAnswer = 100, window = 200;
    const messages: FlujoChatMessage[] = [], sizes = new Map<number, number>();
    let first = '', last = '';
    for (let answer = 1; answer <= answers; answer++) {
      for (let count = 0; count < messagesAnAnswer; count++) messages.push(message(messages.length));
      const { id } = await archiveModelDispatch(requestOf(messages, 'chat', wireOf(messages.slice(-window))));
      first ||= id;
      last = id;
      if (answer % 100 === 0) sizes.set(answer, await bytesOf());
    }
    const grownIn = (from: number, to: number) => sizes.get(to)! - sizes.get(from)!;
    expect(grownIn(900, 1_000) / grownIn(100, 200)).toBeLessThan(1.5);
    // Every message is kept as it is in the chat and as it was sent, and both together fit into what the messages are.
    expect(sizes.get(answers)!).toBeLessThan(JSON.stringify(messages).length);
    expect((await readModelTurnSnapshot('chat', last))!.canonicalMessages).toEqual(messages);
    expect((await readModelTurnSnapshot('chat', first))!.canonicalMessages).toEqual(messages.slice(0, messagesAnAnswer));
  }, 300_000);

  it('reads what a request was, to the byte, as the former way kept it', async () => {
    const circular: Record<string, unknown> = { name: 'around' };
    circular.self = circular;
    const picture = `data:image/png;base64,${Buffer.from('a picture').toString('base64')}`;
    const localImage = path.join(tempDir, 'local picture.webp');
    await fs.writeFile(localImage, 'a local picture');
    const input = {
      ...requestOf([message(0), message(1, 9_000), { id: 'open', role: 'user', timestamp: 3, content: [{ type: 'image_url', image_url: { url: picture } }] } as FlujoChatMessage, message(2, 90_000)]),
      genericWire: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: picture } }, { type: 'text', text: '\ud83d\ude80 \u2028 \ud800 "quoted" \\ \u0000' }] }] as never,
      sdkRequest: {
        circular, when: new Date(0), nothing: null, missing: undefined, list: [undefined, , BigInt(1), Symbol('s'), NaN, () => 1], call: () => 1,
        apiKey: 'secret', env: { PATH: 'x' }, signal: new AbortController().signal, schema: z.object({ query: z.string() }),
        link: 'https://user:word@example.test/a?token=1&keep=2', input: [{ type: 'local_image', path: localImage }, { type: 'local_image', path: `${localImage}.gone` }],
        file: { type: 'base64', data: Buffer.from('a file').toString('base64'), filename: 'notes.pdf' }, sound: { type: 'input_audio', data: '', format: 'wav' },
        2: 'a number as a name', 1: 'comes first', '': 'no name', empty: [], none: {},
      },
      modelInput: { systemMessage: null, wireMessages: [], inputMode: 'full-history' as const, counts: { threaded: 4, sent: 4, folded: 0, scopedOut: 0, handoffStripped: 0 },
        provenance: Array.from({ length: 2_000 }, (_, index) => ({ id: `message-${index}`, role: 'user', status: 'sent' as const, preview: 'https://example.test/?token=1' })) },
    };
    const { request } = await formerRequest(input);
    const entry = await archiveModelDispatch(input);
    forgetAll();
    expect(withPlainMedia(await readText('chat', entry.id)))
      .toBe(withPlainMedia(JSON.stringify({ version: 3, entry, ...request })));
  });

  it('keeps every request when a power cut ends a write anywhere', async () => {
    const messages = [message(0), message(1, 3_000)];
    const { id: before } = await archiveModelDispatch(requestOf(messages));
    await updateModelDispatchOutcome('chat', before, 'completed');
    const log = path.join(tempDir, 'chat', 'turns.log'), whole = await fs.readFile(log);
    const expected = await readText('chat', before);
    await archiveModelDispatch(requestOf([...messages, message(2, 500)]));
    const longer = await fs.readFile(log);
    for (let end = whole.length; end < longer.length; end += 7) {
      for (const rest of [Buffer.alloc(0), Buffer.alloc(longer.length - end)]) {
        await fs.writeFile(log, Buffer.concat([longer.subarray(0, end), rest]));
        forgetAll();
        expect(await readText('chat', before)).toBe(expected);
        const { id } = await archiveModelDispatch(requestOf([...messages, message(3, 700)]));
        forgetAll();
        expect((await readModelTurnSnapshot('chat', id))!.canonicalMessages).toEqual([...messages, message(3, 700)]);
        expect(await readText('chat', before)).toBe(expected);
      }
    }
  }, 60_000);

  it('keeps what came after a write that a power cut ended, and what is said again', async () => {
    const said = [message(0), message(1, 3_000)], log = path.join(tempDir, 'chat', 'turns.log');
    await archiveModelDispatch(requestOf([message(9)]));
    const { length: size } = await fs.readFile(log);
    await archiveModelDispatch(requestOf(said));
    const bytes = await fs.readFile(log);
    bytes.fill(0, (frameAt(bytes, size) as Frame).textsAt);
    await fs.writeFile(log, bytes);
    forgetAll();
    const { id: next } = await archiveModelDispatch(requestOf([message(2)]));
    forgetAll();
    const { id: again } = await archiveModelDispatch(requestOf(said));
    forgetAll();
    expect((await readModelTurnSnapshot('chat', next))!.canonicalMessages).toEqual([message(2)]);
    expect((await readModelTurnSnapshot('chat', again))!.canonicalMessages).toEqual(said);
  });

  it('knows what a chat holds without unpacking all of its texts', async () => {
    const messages: FlujoChatMessage[] = [];
    for (let answer = 0; answer < 60; answer++) {
      messages.push(message(answer, 3_000));
      await archiveModelDispatch(requestOf(messages));
    }
    forgetAll();
    mockUnpacked.mockClear();
    await archiveModelDispatch(requestOf([...messages, message(60)]));
    expect(mockUnpacked.mock.calls.length).toBeLessThan(3);
  });

  it('goes on after another process wrote into the same chat', async () => {
    const state = globalThis as { __flujoModelTurnsV1?: Map<string, unknown> };
    const { id: first } = await archiveModelDispatch(requestOf([message(0)]));
    const own = new Map(state.__flujoModelTurnsV1);
    forgetAll();
    const { id: second } = await archiveModelDispatch(requestOf([message(0), message(1)]));
    forgetAll();
    for (const [directory, known] of own) state.__flujoModelTurnsV1!.set(directory, known);
    const { id: third } = await archiveModelDispatch(requestOf([message(0), message(1), message(2)]));
    for (const [index, id] of [first, second, third].entries()) {
      expect((await readModelTurnSnapshot('chat', id))!.canonicalMessages).toHaveLength(index + 1);
    }
  });

  it('archives and streams a request of any size', async () => {
    const huge = { id: 'huge', role: 'user', timestamp: 1, content: wordsOf(7, 1024).repeat(80 * 1024) } as FlujoChatMessage;
    const { id } = await archiveModelDispatch({ ...requestOf([huge]), genericWire: [], sdkRequest: {} });
    let bytes = 0, longest = 0;
    for await (const part of (await readModelTurnSnapshotResponse('chat', id))!) {
      bytes += part.length;
      longest = Math.max(longest, part.length);
    }
    expect(bytes).toBeGreaterThan(80 * 1024 * 1024);
    expect(longest).toBeLessThan(1024 * 1024);
    expect(await bytesOf()).toBeLessThan(1024 * 1024);
  }, 60_000);

  it('stops reading, and lets go of the files, when nobody wants the answer any more', async () => {
    const { id } = await archiveModelDispatch(requestOf(Array.from({ length: 2_000 }, (_, index) => message(index, 1_500))));
    const opened: Array<{ closed: boolean }> = [], open = fs.open.bind(fs);
    jest.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
      const handle = await open(...args), file = { closed: false }, close = handle.close.bind(handle);
      opened.push(file);
      handle.close = async () => { await close(); file.closed = true; };
      return handle;
    });
    const abort = new AbortController();
    const aborted = (await readModelTurnSnapshotResponse('chat', id, abort.signal, true))!.getReader();
    await aborted.read();
    abort.abort();
    await expect((async () => { while (!(await aborted.read()).done); })()).rejects.toThrow();
    await (await readModelTurnSnapshotResponse('chat', id))!.cancel();
    await waitUntil(() => opened.length > 1 && opened.every(({ closed }) => closed), { waitingFor: 'the files to be closed' });
  });

  it('keeps the outcome of requests that were archived before, whichever version they have', async () => {
    const dispatch = { ...requestOf([message(0)]), id: 'former', timestamp: 5 };
    for (const [version, long] of [[1, false], [2, false], [2, true]] as const) {
      const id = `former-${version}-${long}`;
      const text = await writeFormerTurn(tempDir, { ...dispatch, id, outcome: 'error' }, version, long);
      expect(await readText('chat', id)).toBe(text.replace('"outcome":"running"', '"outcome":"error"'));
      await updateModelDispatchOutcome('chat', id, 'cancelled');
      forgetAll();
      expect(await readText('chat', id)).toBe(text.replace(/"outcome":"(?:running|error)"/, '"outcome":"cancelled"'));
    }
  });

  it('never brings back a chat for the outcome of a request that is gone', async () => {
    const { id } = await archiveModelDispatch(requestOf([message(0)]));
    await deleteModelTurnArchive('chat');
    await expect(updateModelDispatchOutcome('chat', id, 'completed')).rejects.toThrow('never archived');
    await expect(fs.access(path.join(tempDir, 'chat'))).rejects.toThrow();
  });

  it('gives a request that has to be found again its own name only once', async () => {
    await archiveModelDispatch({ ...requestOf([message(0)]), id: 'native' });
    await expect(archiveModelDispatch({ ...requestOf([message(0)]), id: 'native' })).rejects.toThrow('already exists');
    await writeFormerTurn(tempDir, { ...requestOf([message(0)]), id: 'former', timestamp: 5 }, 2);
    await expect(archiveModelDispatch({ ...requestOf([message(0)]), id: 'former' })).rejects.toThrow('already exists');
  });

  (process.platform === 'win32' ? it.skip : it)('neither follows a link nor waits for a pipe that stands in place of a request', async () => {
    const chat = path.join(tempDir, 'chat'), outside = path.join(tempDir, 'outside.json.gz');
    await fs.mkdir(chat);
    await fs.writeFile(outside, 'secret');
    await fs.symlink(outside, path.join(chat, 'link.json.gz'));
    execFileSync('mkfifo', [path.join(chat, 'pipe.v2.json.gz')]);
    for (const id of ['link', 'pipe']) await expect(readModelTurnSnapshot('chat', id)).rejects.toThrow();

    const { id } = await archiveModelDispatch(requestOf([message(1)]));
    execFileSync('mkfifo', [path.join(chat, 'turns.pack')]);
    await expect(readModelTurnSnapshot('chat', id)).rejects.toThrow('is not a file');
  });

  it('knows no turn under an id that cannot be one', async () => {
    await archiveModelDispatch(requestOf([message(0)]));
    for (const id of ['..', 'turns/log', '../chat/x', '']) {
      expect(await readModelTurnSnapshot('chat', id)).toBeUndefined();
      expect(await readModelTurnMedia('chat', id, 'x')).toBeUndefined();
    }
  });

  it('holds model-turn outcome writes behind a coherent recovery capture', async () => {
    const entry = await archiveModelDispatch({
      conversationId: 'capture_conversation', nodeId: 'process_capture', modelId: 'model_capture',
      modelName: 'Capture model', adapter: 'openai', operation: 'create', attempt: 1,
      canonicalMessages: [], genericWire: [], sdkRequest: { messages: [] },
    });
    let settled = false;
    let startUpdate!: () => void;
    const requested = new Promise<void>((resolve) => { startUpdate = resolve; });
    const update = requested.then(() => updateModelDispatchOutcome('capture_conversation', entry.id, 'completed'))
      .then(() => { settled = true; });
    await withWorkspaceRecoveryCapture(async () => {
      startUpdate();
      // The write either queues at the closed gate or (wrongly) finishes: wait for whichever comes first.
      const gate = globalThis.__flujoWorkspaceMutationGates?.get(normalizeWorkspaceName(getCurrentWorkspace()));
      await Promise.race([update, waitUntil(() => (gate?.admissionWaiters.size ?? 0) > 0, { waitingFor: 'the outcome write to queue' })]);
      expect(workspaceMutationStatus().blocked).toBe(true);
      expect(settled).toBe(false);
      expect((await readModelTurnSnapshot('capture_conversation', entry.id))?.entry.outcome).toBe('running');
    });
    await update;
    expect((await readModelTurnSnapshot('capture_conversation', entry.id))?.entry.outcome).toBe('completed');
  });

  it('archives native SDK media, redacts credentials, and updates outcomes', async () => {
    const imageBytes = Buffer.from('real-image-bytes');
    const localImage = path.join(tempDir, 'request.png');
    await fs.writeFile(localImage, imageBytes);

    const entry = await archiveModelDispatch({
      conversationId: 'conversation_1',
      runId: 'run_1',
      nodeId: 'process_1',
      nodeName: 'Research',
      modelId: 'model_1',
      modelName: 'Example Model',
      adapter: 'codex-cli',
      operation: 'thread.runStreamed',
      attempt: 1,
      canonicalMessages: [{
        id: 'user_1',
        role: 'user',
        content: 'inspect this image',
        timestamp: 1,
      }],
      genericWire: [{ role: 'user', content: 'inspect this image' }],
      sdkRequest: {
        apiKey: 'must-not-survive',
        input: [{ type: 'local_image', path: localImage }],
        signedUrl: 'https://example.test/media?token=secret&keep=yes',
      },
      modelInput: {
        systemMessage: null,
        wireMessages: [],
        provenance: [{ id: 'user_1', role: 'user', status: 'emergency-stripped' }],
        counts: {
          threaded: 1,
          sent: 0,
          folded: 0,
          scopedOut: 0,
          handoffStripped: 0,
          emergencyStripped: 1,
        },
        contextCompaction: {
          events: [{
            kind: 'emergency-refit',
            reason: 'test hard limit',
            before: 1_100_000,
            after: 980_000,
            unit: 'characters',
            omittedMessages: 1,
          }],
        },
      },
    });

    expect(entry.mediaCount).toBe(1);
    expect(entry.outcome).toBe('running');

    const snapshot = await readModelTurnSnapshot('conversation_1', entry.id);
    expect(snapshot).toBeDefined();
    expect(snapshot?.sdkRequest).toMatchObject({
      apiKey: '[redacted]',
      signedUrl: 'https://example.test/media?token=%5Bredacted%5D&keep=yes',
    });
    expect(snapshot?.media[0]).toMatchObject({
      parameterPath: 'sdkRequest.input[0].path',
      kind: 'image',
      mimeType: 'image/png',
      encoding: 'file',
    });
    expect(JSON.stringify(snapshot?.sdkRequest)).not.toContain(localImage);
    expect(snapshot?.provenance?.[0].status).toBe('emergency-stripped');
    expect(snapshot?.contextCompaction?.events[0]).toMatchObject({
      kind: 'emergency-refit',
      before: 1_100_000,
      after: 980_000,
    });

    const archivedMedia = await readModelTurnMedia(
      'conversation_1',
      entry.id,
      snapshot!.media[0].id,
    );
    expect(Buffer.from(await new Response(archivedMedia?.bytes).arrayBuffer())).toEqual(imageBytes);

    await updateModelDispatchOutcome('conversation_1', entry.id, 'completed');
    expect((await readModelTurnSnapshot('conversation_1', entry.id))?.entry.outcome).toBe('completed');

    await deleteModelTurnArchive('conversation_1');
    expect(await readModelTurnSnapshot('conversation_1', entry.id)).toBeUndefined();
  });

  it('redacts opaque Gemini thought signatures from diagnostic archives', async () => {
    const entry = await archiveModelDispatch({
      conversationId: 'conversation_signature',
      nodeId: 'process_signature',
      modelId: 'model_signature',
      modelName: 'Gemini',
      adapter: 'gemini',
      operation: 'models.generateContent',
      attempt: 1,
      canonicalMessages: [{
        id: 'assistant_signature',
        role: 'assistant',
        content: null,
        timestamp: 1,
        tool_calls: [{
          id: 'call_signature',
          type: 'function',
          function: { name: 'lookup', arguments: '{"query":"x"}' },
          providerMetadata: { gemini: { thoughtSignature: 'opaque-signature' } },
        }],
      }],
      genericWire: [],
      sdkRequest: {
        contents: [{
          role: 'model',
          parts: [{
            functionCall: { name: 'lookup', args: { query: 'x' } },
            thoughtSignature: 'opaque-signature',
          }],
        }],
      },
    });

    const snapshot = await readModelTurnSnapshot('conversation_signature', entry.id);
    expect(snapshot?.canonicalMessages[0]).toMatchObject({
      tool_calls: [{
        providerMetadata: { gemini: { thoughtSignature: '[redacted]' } },
      }],
    });
    expect(snapshot?.sdkRequest).toMatchObject({
      contents: [{ parts: [{ thoughtSignature: '[redacted]' }] }],
    });
    expect(JSON.stringify(snapshot)).not.toContain('opaque-signature');
  });

  it('extracts inline base64 media from provider parameters', async () => {
    const entry = await archiveModelDispatch({
      conversationId: 'conversation_2',
      nodeId: 'process_2',
      modelId: 'model_2',
      modelName: 'Gemini',
      adapter: 'gemini',
      operation: 'models.generateContent',
      attempt: 1,
      canonicalMessages: [],
      genericWire: [],
      sdkRequest: {
        contents: [{ inlineData: { mimeType: 'image/png', data: Buffer.from('png').toString('base64') } }],
      },
    });

    const snapshot = await readModelTurnSnapshot('conversation_2', entry.id);
    expect(snapshot?.media).toHaveLength(1);
    expect(snapshot?.media[0].encoding).toBe('base64');
    expect(JSON.stringify(snapshot?.sdkRequest)).not.toContain(Buffer.from('png').toString('base64'));
  });

  it('archives the JSON Schema projection of Zod SDK parameters, not Zod internals', async () => {
    const entry = await archiveModelDispatch({
      conversationId: 'conversation_zod',
      nodeId: 'process_zod',
      modelId: 'model_zod',
      modelName: 'Claude',
      adapter: 'claude-cli',
      operation: 'query',
      attempt: 1,
      canonicalMessages: [],
      genericWire: [],
      sdkRequest: {
        inputSchema: z.object({ query: z.string().describe('Search query') }),
      },
    });

    const snapshot = await readModelTurnSnapshot('conversation_zod', entry.id);
    expect(snapshot?.sdkRequest).toMatchObject({
      inputSchema: {
        type: 'object',
        properties: { query: { type: 'string', description: 'Search query' } },
        required: ['query'],
      },
    });
    expect(JSON.stringify(snapshot?.sdkRequest)).not.toContain('_zod');
  });
});
