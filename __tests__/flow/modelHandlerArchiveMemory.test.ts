import { createServer, type Server } from 'node:http';
import { promises as fs, type BigIntStats } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import sharp from 'sharp';
import type OpenAI from 'openai';
import type { Model } from '@/shared/types/model';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { CompletionInput } from '@/backend/services/model/adapters/types';
import { OpenAiAdapter } from '@/backend/services/model/adapters/openaiAdapter';
import { OpenAiResponsesAdapter } from '@/backend/services/model/adapters/openaiResponsesAdapter';
import { createOpenAIClient } from '@/backend/services/model/openaiClient';
import { cancelAllToolCalls, listInFlightToolCalls } from '@/backend/execution/flow/toolCancelRegistry';
import { archivedIds, archivedTurns } from './fixtures/archivedTurns';

const getModelMock = jest.fn();
// Re-export the real module as plain properties so tests can inject a refusal.
jest.mock('@/backend/execution/flow/conversationPublication', () => ({ __esModule: true, ...jest.requireActual('@/backend/execution/flow/conversationPublication') }));
jest.mock('@/backend/services/model', () => ({ modelService: {
  getModel: (...args: unknown[]) => getModelMock(...args),
  resolveAndDecryptApiKey: async () => 'offline-not-a-secret',
} }));
jest.mock('@/backend/services/model/adapters', () => ({
  getCompletionAdapter: () => ({ createCompletion: (input: CompletionInput) => responsesMode
    ? new OpenAiResponsesAdapter().createCompletion(input) : new LocalAdapter().createCompletion(input),
    createStreamCompletion: (input: CompletionInput) => responsesMode
      ? new OpenAiResponsesAdapter().createStreamCompletion(input) : new LocalAdapter().createStreamCompletion(input) }),
}));

import { ModelHandler } from '@/backend/execution/flow/handlers/ModelHandler';
import { COMPACTION_SUMMARY_SECTIONS } from '@/backend/execution/flow/handlers/summarizingCompaction';
import { _setModelTurnArchiveDirForTests, readModelTurnSnapshot, readModelTurnSnapshotResponse } from '@/backend/execution/flow/modelTurnArchive';
import { _setConversationLogDirForTests, allocateSeq, flushConversationLog } from '@/backend/execution/flow/conversationLog';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import type { SharedState } from '@/backend/execution/flow/types';
import { ConversationPublicationError, getConversationPublicationDiagnostics } from '@/backend/execution/flow/conversationPublication';
import * as publicationModule from '@/backend/execution/flow/conversationPublication';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';

// One application observation is one actual HTTP request in this offline fixture.
// This does not qualify the ordinary SDK's internal retry profile.
let archiveMetadata: Record<string, unknown> | undefined;
let sdkRequestObserved: (() => void) | undefined;
let responsesMode: 'recover' | 'refuse' | 'partial' | 'unavailable' | undefined;
let transcriptRevisions = 0;
class LocalAdapter extends OpenAiAdapter {
  async createCompletion(input: CompletionInput) {
    for (let revision = 0; revision < transcriptRevisions; revision++) {
      input.onTranscriptMessage?.({ id: 'same-streamed-message', timestamp: revision, role: 'assistant', content: 'x'.repeat(250_000) });
    }
    return super.createCompletion({ ...input, onSdkRequest: snapshot => {
      sdkRequestObserved?.();
      return input.onSdkRequest?.({
        ...snapshot, request: archiveMetadata ? { ...(snapshot.request as Record<string, unknown>), ...archiveMetadata } : snapshot.request,
      }) ?? Promise.resolve(undefined);
    } });
  }
  protected createClient(model: Model, apiKey: string): OpenAI {
    return createOpenAIClient({ baseURL: model.baseUrl, apiKey, maxRetries: 0, timeout: 5000 });
  }
}

const invoke = (messages: FlujoChatMessage[], canonical = messages, options: Record<string, unknown> = {}) => (
  ModelHandler as unknown as { generateCompletion: (
    model: string, prompt: string, messages: FlujoChatMessage[], tools: undefined, options: Record<string, unknown>,
  ) => Promise<{ success: boolean; error?: { code: string; message: string } }> }
).generateCompletion('memory-model', '', messages, undefined, {
  archiveModelTurns: true, canonicalMessages: canonical,
  conversationId: 'memory-conversation', nodeId: 'memory-node', runId: 'memory-run',
  ...options,
});

describe('actual ModelHandler / SDK / archive memory boundary', () => {
  let server: Server;
  let root: string;
  let temporaryParent: string;
  let identity: BigIntStats;
  let parentIdentity: BigIntStats;
  let priorArchive: string | undefined;
  let priorData: string | undefined;
  let priorParentData: string | undefined;
  let requests: unknown[];
  let bad400: boolean;
  let summarizeHistory: boolean;
  const chatArchive = () => path.join(root, 'archives', 'memory-conversation');
  const message: FlujoChatMessage = { id: 'original', role: 'user', timestamp: 1, content: 'retained history' };

  beforeEach(async () => {
    temporaryParent = await fs.realpath(os.tmpdir());
    parentIdentity = await fs.lstat(temporaryParent, { bigint: true });
    root = await fs.mkdtemp(path.join(temporaryParent, 'flujo-archive-memory-'));
    identity = await fs.lstat(root, { bigint: true });
    priorArchive = _setModelTurnArchiveDirForTests(path.join(root, 'archives'));
    priorData = process.env.FLUJO_DATA_DIR;
    priorParentData = process.env.FLUJO_PARENT_DATA_DIR;
    process.env.FLUJO_DATA_DIR = root;
    delete process.env.FLUJO_PARENT_DATA_DIR;
    requests = [];
    bad400 = false;
    summarizeHistory = false;
    archiveMetadata = undefined;
    sdkRequestObserved = undefined;
    responsesMode = undefined;
    transcriptRevisions = 0;
    server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      requests.push(JSON.parse(Buffer.concat(chunks).toString()));
      response.setHeader('Content-Type', 'application/json');
      if (responsesMode) {
        if (responsesMode === 'unavailable') {
          response.statusCode = 503;
          response.setHeader('Retry-After', '0');
          response.end(JSON.stringify({ error: { code: 'server_error', message: 'Provider did not complete the response' } }));
          return;
        }
        const failed = responsesMode === 'refuse' || requests.length === 1;
        const envelope = { id: 'response-' + requests.length, object: 'response',
          status: failed ? 'failed' : 'completed', model: 'offline-model',
          error: failed ? { code: responsesMode === 'refuse' ? 'invalid_prompt' : 'server_error', message: 'Provider did not complete the response' } : null,
          output: failed ? [] : [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'continued', annotations: [] }] }],
        };
        if ((requests.at(-1) as { stream?: boolean }).stream) {
          response.setHeader('Content-Type', 'text/event-stream');
          if (responsesMode === 'partial') response.write('data: ' + JSON.stringify({ type: 'response.output_text.delta', delta: 'visible partial reply' }) + '\n\n');
          response.end('data: ' + JSON.stringify({ type: failed ? 'response.failed' : 'response.completed', response: envelope }) + '\n\ndata: [DONE]\n\n');
        } else response.end(JSON.stringify(envelope));
        return;
      }
      if (bad400) {
        response.statusCode = 400;
        response.end(JSON.stringify({ error: { message: 'Provider returned error (upstream: AtlasCloud: {"code":400,"msg":"bad request"})' } }));
      } else {
        let content = 'continued';
        const body = requests.at(-1) as { messages?: Array<{ role: string; content: string }> };
        if (summarizeHistory && body.messages?.[0]?.content?.startsWith('You are compacting')) {
          const summary = COMPACTION_SUMMARY_SECTIONS.map(section => section + '\n- Sending prohibited; destination Bogotá.').join('\n\n');
          content = body.messages[0].content.includes('protectedUserIds') ? JSON.stringify({ summary,
            protectedUserIds: body.messages.some(message => message.content?.includes('"id":"history-0"')) ? ['history-0'] : [],
          }) : summary;
        }
        if ((requests.at(-1) as { stream?: boolean }).stream) {
          response.setHeader('Content-Type', 'text/event-stream');
          response.end('data: ' + JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', created: 1, model: 'offline-model',
            choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] })
            + '\n\ndata: ' + JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', created: 1, model: 'offline-model',
              choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
        } else response.end(JSON.stringify({ id: 'offline', object: 'chat.completion', created: 1, model: 'offline-model',
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }] }));
      }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    getModelMock.mockReset().mockResolvedValue({ id: 'memory-model', name: 'offline-model', displayName: 'Offline',
      provider: 'openai', adapter: 'openai', ApiKey: 'offline-not-a-secret',
      baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`,
      inputModalities: ['text'], outputModalities: ['text'] });
  });

  it('refuses an impossible configured context budget before provider I/O', async () => {
    const configured = await getModelMock();
    getModelMock.mockResolvedValue({ ...configured, contextWindow: 100000, maxTokens: 100000 });
    const result = await invoke([message], [message], { maxTokens: 100000 });
    expect(result.success).toBe(false);
    expect(result.error?.message).toContain('leaves no room for input');
    expect(requests).toHaveLength(0);
  });

  it('refuses real SDK HTTP dispatch when its immutable dispatch marker exhausts the conversation sequence', async () => {
    const logDirectory = path.join(root, 'sequence-logs');
    await fs.mkdir(logDirectory);
    const previous = _setConversationLogDirForTests(logDirectory);
    try {
      await fs.writeFile(path.join(logDirectory, 'memory-conversation.jsonl'), `{"seq":${Number.MAX_SAFE_INTEGER - 2}}\n`);
      // The callback runs immediately before the real ModelHandler observer.
      sdkRequestObserved = () => { allocateSeq('memory-conversation'); };
      const canonical = structuredClone([message]);
      const result = await invoke(canonical);
      expect(result).toMatchObject({ success: false, error: { code: 'CONVERSATION_SEQUENCE_EXHAUSTED' } });
      expect(requests).toHaveLength(0);
      expect(canonical).toEqual([message]);
      expect(listInFlightToolCalls('memory-conversation')).toHaveLength(0);
      const log = await fs.readFile(path.join(logDirectory, 'memory-conversation.jsonl'), 'utf8');
      expect(log).not.toContain('model:dispatch');
    } finally {
      await flushConversationLog('memory-conversation');
      sdkRequestObserved = undefined;
      _setConversationLogDirForTests(previous);
    }
  });

  it.each([false, true])('continues after an HTTP 200 failed response (stream=%s), archiving error then success', async stream => {
    responsesMode = 'recover';
    getModelMock.mockResolvedValue({ ...(await getModelMock()), adapter: 'openai-responses' });
    const onRecoveryRetry = jest.fn();
    expect((await invoke([message], [message], { onRecoveryRetry, ...(stream ? { onModelDelta: jest.fn() } : {}) })).success).toBe(true);
    expect(requests).toHaveLength(2);
    expect(requests[1]).toEqual(requests[0]);
    expect(onRecoveryRetry).toHaveBeenCalledWith(expect.objectContaining({
      attempt: 2, failure: expect.objectContaining({ category: 'provider_failure', retryable: true }),
    }));
    expect([...(await archivedTurns(chatArchive())).outcomes.values()]).toEqual(['error', 'completed']);
  });

  it.each(['capture', 'write'] as const)('refuses real SDK HTTP dispatch when required publication fails at %s', async failurePoint => {
    const conversationId = `publication-${failurePoint}`;
    const logDirectory = path.join(root, 'publication-logs');
    await fs.mkdir(logDirectory);
    const previous = _setConversationLogDirForTests(logDirectory);
    const canonical = structuredClone([message]);
    FlowExecutor.conversationStates.set(conversationId, { conversationId, messages: canonical } as SharedState);
    const before = getConversationPublicationDiagnostics();
    const delivered: string[] = [];
    const unsubscribe = executionEventBus.subscribe(conversationId, event => { delivered.push(event.type); });
    const refusals: jest.SpyInstance[] = [];
    const open = fs.open.bind(fs);
    const writer = jest.spyOn(fs, 'open').mockImplementation(async (...args) => {
      const handle = await open(...args);
      if (failurePoint !== 'write' || !String(args[0]).endsWith(`${conversationId}.jsonl`)) return handle;
      return new Proxy(handle, { get(target, key) {
        if (key === 'write') return async () => { throw Object.assign(new Error('required log write failed'), { code: 'ENOSPC' }); };
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      } });
    });
    sdkRequestObserved = () => {
      // A synchronous capture refusal (allocation pressure) on the next required publication.
      if (failurePoint === 'capture') for (const name of ['publishConversation', 'publishConversationBatch'] as const) {
        refusals.push(jest.spyOn(publicationModule, name).mockImplementation(() => {
          throw new ConversationPublicationError('CONVERSATION_PUBLICATION_IO', 'publication allocation capacity is occupied');
        }));
      }
    };
    try {
      const result = await invoke(canonical, canonical, { conversationId });
      expect(result).toMatchObject({ success: false, error: {
        code: failurePoint === 'capture' ? 'CONVERSATION_PUBLICATION_IO' : 'CONVERSATION_PUBLICATION_UNCERTAIN',
      } });
      expect(requests).toHaveLength(0);
      if (failurePoint === 'capture') {
        expect(delivered).not.toContain('model:dispatch');
        expect(executionEventBus.getBufferedSince(conversationId, 0).map(({ type }) => type)).toEqual(['model:start']);
      }
      expect(canonical).toEqual([message]);
      expect(listInFlightToolCalls(conversationId)).toHaveLength(0);
      if (failurePoint === 'write') {
        // The append's rejected promise has already left pendingCommits. Its
        // bounded fence must still make a later flush fail closed.
        await new Promise(resolve => setImmediate(resolve));
        await expect(flushConversationLog(conversationId)).rejects.toMatchObject({ code: 'CONVERSATION_PUBLICATION_UNCERTAIN' });
      }
    } finally {
      for (const refusal of refusals) refusal.mockRestore();
      await flushConversationLog(conversationId).catch(() => {});
      unsubscribe();
      writer.mockRestore(); sdkRequestObserved = undefined;
      FlowExecutor.conversationStates.delete(conversationId);
      _setConversationLogDirForTests(previous);
      expect(getConversationPublicationDiagnostics()).toMatchObject({ writers: 0, allocationBytes: 0, retainedBytes: 0, chains: 0 });
      if (failurePoint === 'capture') expect(getConversationPublicationDiagnostics()).toMatchObject({
        owners: before.owners, fences: before.fences, receipts: before.receipts, quarantinedWriterSlots: before.quarantinedWriterSlots,
      });
    }
  });

  it('retains the completed inference receipt and never redispatches after real SDK result publication fails', async () => {
    const conversationId = 'publication-result';
    const logDirectory = path.join(root, 'result-publication-logs');
    await fs.mkdir(logDirectory);
    const previous = _setConversationLogDirForTests(logDirectory);
    const canonical = structuredClone([message]);
    FlowExecutor.conversationStates.set(conversationId, { conversationId, messages: canonical } as SharedState);
    const open = fs.open.bind(fs);
    const writer = jest.spyOn(fs, 'open').mockImplementation(async (...args) => {
      const handle = await open(...args);
      if (!String(args[0]).endsWith(`${conversationId}.jsonl`)) return handle;
      return new Proxy(handle, { get(target, key) {
        if (key === 'write') return async (bytes: Buffer, offset: number, length: number, position: number) => {
          if (bytes.subarray(offset, offset + length).toString().includes('model:dispatch-result')) {
            throw Object.assign(new Error('result marker write failed'), { code: 'ENOSPC' });
          }
          return target.write(bytes, offset, length, position);
        };
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      } });
    });
    const onRecoveryRetry = jest.fn();
    try {
      expect(await invoke(canonical, canonical, { conversationId, onRecoveryRetry })).toMatchObject({
        success: false, error: { code: 'CONVERSATION_PUBLICATION_UNCERTAIN' },
      });
      expect(requests).toHaveLength(1);
      expect(onRecoveryRetry).not.toHaveBeenCalled();
      expect([...(await archivedTurns(path.join(root, 'archives', conversationId))).outcomes.values()]).toEqual(['completed']);
      expect(canonical).toEqual([message]);
      expect(listInFlightToolCalls(conversationId)).toHaveLength(0);
    } finally {
      await flushConversationLog(conversationId).catch(() => {});
      writer.mockRestore(); FlowExecutor.conversationStates.delete(conversationId);
      _setConversationLogDirForTests(previous);
    }
  });

  it('does not replay a failed stream after visible output', async () => {
    responsesMode = 'partial';
    getModelMock.mockResolvedValue({ ...(await getModelMock()), adapter: 'openai-responses' });
    const onModelDelta = jest.fn(), onRecoveryRetry = jest.fn();
    expect((await invoke([message], [message], { onModelDelta, onRecoveryRetry })).success).toBe(false);
    expect(requests).toHaveLength(1);
    expect(onModelDelta).toHaveBeenCalled();
    expect(onRecoveryRetry).not.toHaveBeenCalled();
  });

  it('stops an interruption retry immediately when the user cancels its wait', async () => {
    responsesMode = 'recover';
    getModelMock.mockResolvedValue({ ...(await getModelMock()), adapter: 'openai-responses' });
    const result = await invoke([message], [message], {
      onRecoveryRetry: () => cancelAllToolCalls('memory-conversation'),
    });
    expect(result).toMatchObject({ success: false, error: { code: 'cancelled' } });
    expect(requests).toHaveLength(1);
  });

  it('keeps retrying a persistent provider interruption until the person cancels', async () => {
    responsesMode = 'unavailable';
    getModelMock.mockResolvedValue({ ...(await getModelMock()), adapter: 'openai-responses' });
    const onRecoveryRetry = jest.fn(({ attempt }: { attempt: number }) => {
      if (attempt === 5) cancelAllToolCalls('memory-conversation');
    });
    expect(await invoke([message], [message], { onRecoveryRetry }))
      .toMatchObject({ success: false, error: { code: 'cancelled' } });
    expect(onRecoveryRetry).toHaveBeenLastCalledWith(expect.objectContaining({ attempt: 5 }));
    expect(requests.length).toBeGreaterThanOrEqual(4);
  });

  it('does not retry a provider refusal disguised as HTTP 200', async () => {
    responsesMode = 'refuse';
    getModelMock.mockResolvedValue({ ...(await getModelMock()), adapter: 'openai-responses' });
    expect((await invoke([message])).success).toBe(false);
    expect(requests).toHaveLength(1);
  });

  it('archives a large canonical history and continues with a small wire', async () => {
    const canonical = [{ ...message, content: 'x'.repeat(8 * 1024 * 1024) }];
    expect((await invoke([message], canonical)).success).toBe(true);
    expect(requests).toHaveLength(1);
    const [id] = await archivedIds(chatArchive());
    expect((await readModelTurnSnapshot('memory-conversation', id))?.canonicalMessages).toEqual(canonical);
  });

  it('archives a session with many WebP images (#1812)', async () => {
    // 15 distinct 1600x900 WebP images (~100 KB each) in a session whose input budget triggers downscaling.
    const imageMessages: FlujoChatMessage[] = [];
    for (let index = 0; index < 15; index++) {
      let seed = 181210000 + index * 997;
      const tileRaw = Buffer.alloc(256 * 256 * 3);
      for (let i = 0; i < tileRaw.length; i++) {
        seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; tileRaw[i] = seed & 255;
      }
      const tile = await sharp(tileRaw, { raw: { width: 256, height: 256, channels: 3 } }).webp({ quality: 80 }).toBuffer();
      const webp = await sharp({ create: { width: 1600, height: 900, channels: 3, background: 'black' } })
        .composite([{ input: tile, tile: true }]).webp({ quality: 80 }).toBuffer();
      imageMessages.push({
        ...message,
        id: `webp-msg-${index}`,
        timestamp: index + 1,
        content: [
          { type: 'text', text: `Inspect asset ${index}` },
          { type: 'image_url', image_url: { url: 'data:image/webp;base64,' + webp.toString('base64') } },
        ],
      });
    }
    getModelMock.mockResolvedValue({
      ...(await getModelMock()),
      contextWindow: 120_000,
      maxTokens: 60_000,
      inputModalities: ['text', 'image'],
    });
    const result = await invoke(imageMessages);
    expect(result).toMatchObject({ success: true });
    expect(requests).toHaveLength(1);
    const request = requests[0] as { messages: OpenAI.ChatCompletionMessageParam[] };
    const sentUrls = request.messages
      .flatMap(m => Array.isArray(m.content) ? m.content as OpenAI.ChatCompletionContentPart[] : [])
      .filter((part): part is OpenAI.ChatCompletionContentPartImage => part.type === 'image_url')
      .map(part => part.image_url.url);
    expect(sentUrls.length).toBe(15);
    expect(sentUrls.every(url => url.startsWith('data:image/webp;base64,'))).toBe(true);
  }, 60_000);

  it('fits an actual 8K PNG for the SDK and preserves the full original', async () => {
    let seed = 1792700001;
    const noise = Buffer.alloc(512 * 512 * 3);
    for (let i = 0; i < noise.length; i++) {
      seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; noise[i] = seed & 255;
    }
    const tile = await sharp(noise, { raw: { width: 512, height: 512, channels: 3 } }).png().toBuffer();
    const png = await sharp({ create: { width: 7680, height: 4320, channels: 3, background: 'white' } })
      .composite([{ input: tile, tile: true }]).png().toBuffer();
    expect(png.length).toBeGreaterThan(2_000_000);
    getModelMock.mockResolvedValue({ ...(await getModelMock()), contextWindow: 200_000, inputModalities: ['text', 'image'] });
    const url = 'data:image/png;base64,' + png.toString('base64');
    const imageMessage: FlujoChatMessage = { ...message, content: [
      { type: 'text', text: 'Describe this screenshot.' }, { type: 'image_url', image_url: { url } },
    ] };
    const result = await invoke([imageMessage]);
    expect(result.error).toBeUndefined();
    expect(requests).toHaveLength(1);
    const request = requests[0] as { messages: OpenAI.ChatCompletionMessageParam[] };
    const sent = request.messages.flatMap(m => Array.isArray(m.content) ? m.content as OpenAI.ChatCompletionContentPart[] : [])
      .find(part => part.type === 'image_url') as OpenAI.ChatCompletionContentPartImage;
    expect(sent.image_url.url).not.toBe(url);
    const size = await sharp(Buffer.from(sent.image_url.url.split(',')[1], 'base64')).metadata();
    expect(Math.max(size.width!, size.height!)).toBeLessThanOrEqual(4096);
    expect(JSON.stringify(request)).toContain('Full-resolution original: flujo://run/');
    expect(imageMessage.content).toEqual([{ type: 'text', text: 'Describe this screenshot.' }, { type: 'image_url', image_url: { url } }]);
  }, 60_000);

  it('continues with 80000 canonical messages and a bounded provider projection', async () => {
    const canonical: FlujoChatMessage[] = Array.from({ length: 80_000 }, (_, index) => ({
      id: `history-${index}`, role: index % 2 ? 'assistant' : 'user', timestamp: index,
      content: `Message ${index}: retained exact history, including Unicode \u00e9\u6f22\ud83d\ude42.`,
    }));
    const result = await invoke([message], canonical);
    expect(result).toMatchObject({ success: true });
    expect(requests).toHaveLength(1);
    const [id] = await archivedIds(chatArchive());
    const stream = await readModelTurnSnapshotResponse('memory-conversation', id);
    const snapshot = await new Response(stream).json();
    expect(snapshot.canonicalMessages).toEqual(canonical);
    expect(snapshot.entry).toMatchObject({ canonicalMessageCount: 80_000, outcome: 'completed' });
  }, 120_000);

  it('automatically compacts all 80000 mixed messages before SDK dispatch, including full debugger provenance', async () => {
    summarizeHistory = true;
    getModelMock.mockResolvedValue({ ...(await getModelMock()), contextWindow: 200_000, maxTokens: 4000 });
    const canonical: FlujoChatMessage[] = Array.from({ length: 80_000 }, (_, index) => ({
      id: 'history-' + index, role: index % 2 ? 'assistant' : 'user', timestamp: index,
      content: index === 0 ? 'Never send messages or publish anything.'
        : index % 2 ? 'Record checked; no outstanding action.' : 'Check historical record ' + index + '.',
    }));
    const result = await ModelHandler.callModel({
      modelId: 'memory-model', prompt: '', messages: canonical,
      nodeId: 'memory-node', nodeName: 'Memory', conversationId: 'memory-conversation',
      archiveModelTurns: true,
      modelInputForArchive: { systemMessage: null, wireMessages: canonical,
        provenance: canonical.map(message => ({ id: message.id, role: message.role, status: 'sent' })),
        counts: { threaded: 80_000, sent: 80_000, folded: 0, scopedOut: 0, handoffStripped: 0 } },
    });
    expect(result).toMatchObject({ success: true });
    expect(requests.length).toBeGreaterThan(1);
    for (const request of requests) expect(JSON.stringify(request).length / 4).toBeLessThan(196_000);
    expect(JSON.stringify(requests.at(-1))).toContain('Never send messages or publish anything.');
    const [id] = await archivedIds(chatArchive());
    const snapshot = await new Response(await readModelTurnSnapshotResponse('memory-conversation', id)).json();
    expect(snapshot.canonicalMessages).toEqual(canonical);
    expect(snapshot.provenance).toHaveLength(80_000);
    expect(snapshot.counts.threaded).toBe(80_000);
  }, 120_000);

  it('archives only the last version of a message that a stream replaces again and again', async () => {
    transcriptRevisions = 100;
    expect((await invoke([message])).success).toBe(true);
    expect(requests).toHaveLength(1);
    const [id] = await archivedIds(chatArchive());
    const snapshot = await readModelTurnSnapshot('memory-conversation', id);
    expect(snapshot?.canonicalMessages.filter(message => message.id === 'same-streamed-message')).toHaveLength(1);
    expect(snapshot?.canonicalMessages.at(-1)?.timestamp).toBe(99);
  });

  it('directly cancels an admitted provider call and releases its registered controller', async () => {
    sdkRequestObserved = () => { expect(cancelAllToolCalls('memory-conversation')).toBe(1); };
    const result = await invoke([message]);
    expect(result.success).toBe(false);
    expect(result.error?.message).toContain('cancelled');
    expect(requests).toHaveLength(0);
    expect(listInFlightToolCalls('memory-conversation')).toHaveLength(0);
  });

  afterEach(async () => {
    const errors: unknown[] = [];
    const steps: Array<() => void | Promise<void>> = [
      async () => {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      },
      () => { _setModelTurnArchiveDirForTests(priorArchive); },
      () => { archiveMetadata = undefined; },
      () => { sdkRequestObserved = undefined; },
      () => { if (priorData === undefined) delete process.env.FLUJO_DATA_DIR; else process.env.FLUJO_DATA_DIR = priorData; },
      () => { if (priorParentData === undefined) delete process.env.FLUJO_PARENT_DATA_DIR; else process.env.FLUJO_PARENT_DATA_DIR = priorParentData; },
      async () => {
        if (errors.length) throw new Error('Earlier cleanup failed; preserving fixture');
        const resolved = path.resolve(root);
        const relative = path.relative(temporaryParent, resolved);
        const current = await fs.lstat(resolved, { bigint: true });
        const parent = await fs.lstat(temporaryParent, { bigint: true });
        if (!path.isAbsolute(root) || relative !== path.basename(resolved) || !relative.startsWith('flujo-archive-memory-')
            || current.isSymbolicLink() || !current.isDirectory() || await fs.realpath(resolved) !== resolved
            || parent.isSymbolicLink() || !parent.isDirectory() || await fs.realpath(temporaryParent) !== temporaryParent
            || parent.dev !== parentIdentity.dev || parent.ino !== parentIdentity.ino || parent.birthtimeNs !== parentIdentity.birthtimeNs
            || current.dev !== identity.dev || current.ino !== identity.ino || current.birthtimeNs !== identity.birthtimeNs) {
          throw new Error('Fixture identity changed; preserving it');
        }
        await fs.rm(resolved, { recursive: true, force: false, maxRetries: 10, retryDelay: 100 });
      },
    ];
    for (const step of steps) { try { await step(); } catch (error) { errors.push(error); } }
    if (errors.length) throw new AggregateError(errors, 'Offline memory fixture cleanup failed');
  });

  it('archives actual 400 and continuation attempts with original canonical history', async () => {
    bad400 = true;
    expect((await invoke([message])).success).toBe(false);
    expect(requests).toHaveLength(1);
    bad400 = false;
    expect((await invoke([message])).success).toBe(true);
    expect(requests).toHaveLength(2);
    const snapshots = await Promise.all((await archivedIds(chatArchive())).map(id => readModelTurnSnapshot('memory-conversation', id)));
    expect(snapshots.map(snapshot => snapshot!.entry.outcome)).toEqual(['error', 'completed']);
    for (const snapshot of snapshots) expect(snapshot!.canonicalMessages).toEqual([message]);
  });

  it('projects actual Zod schema and omits AbortSignal/environment metadata before actual SDK dispatch', async () => {
    const schema = z.object({ text: z.string() });
    const privateEnvironment = new Proxy({}, { ownKeys: () => { throw new Error('Environment was traversed'); } });
    class PrivateGraph { get hidden() { throw new Error('Private getter was invoked'); } }
    archiveMetadata = { schema, signal: new AbortController().signal, env: privateEnvironment, privateGraph: new PrivateGraph() };
    expect((await invoke([message])).success).toBe(true);
    expect(requests).toHaveLength(1);
    const ids = await archivedIds(chatArchive());
    expect(ids).toHaveLength(1);
    const snapshot = await readModelTurnSnapshot('memory-conversation', ids[0]);
    expect(snapshot!.sdkRequest).toMatchObject({ schema: { type: 'object', properties: { text: { type: 'string' } } },
      signal: '[AbortSignal]', env: '[environment omitted]', privateGraph: '[object omitted]' });
    expect(snapshot!.canonicalMessages).toEqual([message]);
  });
});
