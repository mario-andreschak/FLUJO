/**
 * Tier 3 — run-scoped resource store.
 *
 * Pins the store's contract: write/read/list round-trips (text + binary),
 * named-overwrite semantics (`${res:NAME}` stability), URI build/parse, the
 * path-safety gate (ids become file names), size/conversation caps returning
 * `{ skipped }` instead of throwing (capture must never break a run), readBy
 * lineage appends, and idempotent per-conversation deletion.
 */
import { promises as fs } from 'fs';
import path from 'path';
import os from 'os';
import * as storage from '@/utils/storage/backend';
import { runResourceUriInChat } from '@/backend/services/runResources/inChat';
import {
  writeRunResource,
  listRunResources,
  listAllRunResources,
  readRunResource,
  readRunResourceRange,
  copyRunResourceToConversation,
  copyFileFromPerson,
  takeRunResourcesAlong,
  getRunResourceLocalPath,
  findRunResourceByName,
  deleteRunResources,
  buildRunResourceUri,
  parseRunResourceUri,
  _setRunResourcesDirForTests,
  _clearRunResourceSettingsCache,
} from '@/backend/services/runResources';
import { captureToolResult } from '@/backend/services/runResources/capture';
import {
  executeRunResourceTool,
  READ_RESOURCE_TOOL_NAME,
} from '@/backend/execution/flow/handlers/runResourceTools';
import { DEFAULT_RUN_RESOURCE_SETTINGS, type RunResourceEntry } from '@/shared/types/runResources';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

// Settings come from storage (loadItem). Pin them to defaults.
jest.mock('@/utils/storage/backend', () => {
  const actual = jest.requireActual('@/utils/storage/backend');
  return {
    ...actual,
    writeFileAtomic: jest.fn((...args: unknown[]) => actual.writeFileAtomic(...args)),
    loadItem: jest.fn(async (_key: unknown, defaultValue: unknown) => ({
      ...(defaultValue as Record<string, unknown>),
    })),
  };
});

let tmpDir: string;
let previousDir: string;

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-runres-'));
  previousDir = _setRunResourcesDirForTests(tmpDir);
});

afterAll(async () => {
  _setRunResourcesDirForTests(previousDir);
  await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

beforeEach(() => {
  _clearRunResourceSettingsCache();
});

const producedBy = { source: 'capture' as const, nodeId: 'node-1' };

it('reuses capture receipts and immutable bytes while rejecting changed content or metadata', async () => {
  const input = { conversationId: 'capture-effects', kind: 'text' as const, name: 'answer', data: { text: 'first result' }, producedBy, idempotencyKey: 'visit-1:capture' };
  const first = await writeRunResource(input) as RunResourceEntry;
  const again = await writeRunResource(input) as RunResourceEntry;
  expect(again.uri).toBe(first.uri);
  await expect(writeRunResource({ ...input, data: { text: 'other result' } })).rejects.toMatchObject({ name: 'RunResourceIdempotencyError' });
  await expect(writeRunResource({ ...input, mimeType: 'text/plain' })).rejects.toMatchObject({ name: 'RunResourceIdempotencyError' });
  const later = await writeRunResource({ ...input, data: { text: 'later result' }, idempotencyKey: 'visit-2:capture' }) as RunResourceEntry;
  expect((await writeRunResource(input) as RunResourceEntry).uri).toBe(first.uri);
  expect((await findRunResourceByName(input.conversationId, 'answer'))?.uri).toBe(later.uri);
  expect((await readRunResource(first.uri))?.contents.contents[0]).toMatchObject({ text: 'first result' });
});

it('copies each source effect once across retries and conflicts on changed source bytes', async () => {
  const source = await writeRunResource({ conversationId: 'effect-child', kind: 'text', data: { text: 'owned source' }, producedBy }) as RunResourceEntry;
  const input = { uri: source.uri, conversationId: 'effect-parent', idempotencyKey: 'visit:source', producedBy };
  const first = await copyRunResourceToConversation(input) as RunResourceEntry;
  const again = await copyRunResourceToConversation(input) as RunResourceEntry;
  expect(again.uri).toBe(first.uri); expect(await listRunResources('effect-parent')).toHaveLength(1);
  await fs.writeFile(path.join(tmpDir, source.conversationId, `${source.id}.dat`), 'changed source');
  await expect(copyRunResourceToConversation(input)).rejects.toMatchObject({ name: 'RunResourceIdempotencyError' });
  expect(await listRunResources('effect-parent')).toHaveLength(1);
});

it.each(['before', 'after'] as const)('reconciles an idempotent copied payload after a %s-index-commit failure', async phase => {
  const child = await writeRunResource({ conversationId: `orphan-child-${phase}`, kind: 'text', data: { text: 'exact source' }, producedBy }) as RunResourceEntry;
  const input = { uri: child.uri, conversationId: `orphan-parent-${phase}`, idempotencyKey: 'visit-source', producedBy };
  const actualWrite = jest.requireActual<typeof storage>('@/utils/storage/backend').writeFileAtomic;
  const atomic = jest.mocked(storage.writeFileAtomic).mockImplementationOnce(async (...args) => {
    if (phase === 'after') await actualWrite(...args);
    throw new Error('index acknowledgement failed');
  });
  const open = jest.spyOn(fs, 'open');
  try {
    await expect(copyRunResourceToConversation(input)).rejects.toThrow('index acknowledgement failed');
    atomic.mockImplementation(actualWrite);
    const files = await fs.readdir(path.join(tmpDir, input.conversationId));
    const payloads = files.filter(filename => filename.endsWith('.dat'));
    expect(payloads).toHaveLength(1);
    const retry = await copyRunResourceToConversation(input) as RunResourceEntry;
    expect(`${retry.id}.dat`).toBe(payloads[0]);
    expect(await listRunResources(input.conversationId)).toHaveLength(1);
    expect(open.mock.calls.filter(([filename, flags]) => String(filename).endsWith(payloads[0]) && flags === 'wx')).toHaveLength(1);
  } finally { atomic.mockImplementation(actualWrite); open.mockRestore(); }
});

async function leavePendingTextPayload(conversationId: string) {
  const input = { conversationId, kind: 'text' as const, data: { text: 'owned result' }, producedBy, idempotencyKey: 'pending-effect' };
  const actualWrite = jest.requireActual<typeof storage>('@/utils/storage/backend').writeFileAtomic;
  const atomic = jest.mocked(storage.writeFileAtomic).mockRejectedValueOnce(new Error('index publication failed'));
  try { await expect(writeRunResource(input)).rejects.toThrow('index publication failed'); }
  finally { atomic.mockImplementation(actualWrite); }
  const payloads = (await fs.readdir(path.join(tmpDir, conversationId))).filter(filename => filename.endsWith('.dat'));
  expect(payloads).toHaveLength(1);
  const filename = path.join(tmpDir, conversationId, payloads[0]);
  expect(await fs.readFile(filename, 'utf8')).toBe(input.data.text);
  expect(await listRunResources(conversationId)).toHaveLength(0);
  return { input, filename };
}

it('reconciles a pending text payload after failed index publication without rewriting its bytes', async () => {
  const { input, filename } = await leavePendingTextPayload('pending-text-retry');
  const write = jest.spyOn(fs, 'writeFile');
  try {
    const retry = await writeRunResource(input) as RunResourceEntry;
    expect(`${retry.id}.dat`).toBe(path.basename(filename));
    expect(write.mock.calls.some(([target]) => target === filename)).toBe(false);
    expect(await fs.readFile(filename, 'utf8')).toBe(input.data.text);
    expect(await listRunResources(input.conversationId)).toHaveLength(1);
  } finally { write.mockRestore(); }
});

it.each(['replacement', 'missing'] as const)('rejects a pending payload pathname that is %s after descriptor open', async mode => {
  const { input, filename } = await leavePendingTextPayload(`pending-swap-${mode}`);
  const actualOpen = fs.open.bind(fs), actualWrite = fs.writeFile.bind(fs);
  let swapped = false;
  const open = jest.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
    const handle = await actualOpen(...args);
    if (args[0] === filename && !swapped) {
      swapped = true;
      try {
        await fs.rename(filename, `${filename}.owned`);
        if (mode === 'replacement') await actualWrite(filename, 'foreign data', { flag: 'wx' });
      } catch (error) { await handle.close(); throw error; }
    }
    return handle;
  });
  try {
    await expect(writeRunResource(input)).rejects.toMatchObject(mode === 'replacement'
      ? { name: 'RunResourceIdempotencyError' } : { code: 'ENOENT' });
    expect(swapped).toBe(true);
    expect(await listRunResources(input.conversationId)).toHaveLength(0);
    expect(await fs.readFile(`${filename}.owned`, 'utf8')).toBe(input.data.text);
    if (mode === 'replacement') expect(await fs.readFile(filename, 'utf8')).toBe('foreign data');
    else await expect(fs.stat(filename)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally { open.mockRestore(); }
});

it.each(['text', 'base64'] as const)('preserves a foreign file created just before a new %s payload write', async encoding => {
  const conversationId = `exclusive-${encoding}`;
  const actualWrite = fs.writeFile.bind(fs), actualOpen = fs.open.bind(fs);
  let missingObserved = false, filename: string | undefined;
  const open = jest.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
    try { return await actualOpen(...args); }
    catch (error) {
      if (String(args[0]).includes(conversationId) && (error as NodeJS.ErrnoException).code === 'ENOENT') missingObserved = true;
      throw error;
    }
  });
  const write = jest.spyOn(fs, 'writeFile').mockImplementation(async (...args: Parameters<typeof fs.writeFile>) => {
    if (String(args[0]).includes(conversationId) && String(args[0]).endsWith('.dat')) {
      filename = String(args[0]);
      if (encoding === 'text') expect(missingObserved).toBe(true);
      await actualWrite(filename, 'foreign bytes must survive', { flag: 'wx' });
    }
    return actualWrite(...args);
  });
  try {
    await expect(writeRunResource({ conversationId, kind: 'text', producedBy,
      ...(encoding === 'text' ? { idempotencyKey: 'new-effect', data: { text: 'new bytes' } }
        : { data: { base64: Buffer.from('new bytes').toString('base64') } }),
    })).rejects.toMatchObject({ code: 'EEXIST' });
    expect(filename).toBeDefined();
    expect(await fs.readFile(filename!, 'utf8')).toBe('foreign bytes must survive');
    expect(await listRunResources(conversationId)).toHaveLength(0);
  } finally { write.mockRestore(); open.mockRestore(); }
});

it('removes all results of a chat together', async () => {
  const raw = await writeRunResource({ conversationId: 'durable-memory', kind: 'text',
    data: { text: 'Exact old observation' }, producedBy: { source: 'tool-result' } }) as RunResourceEntry;
  const summary = await writeRunResource({ conversationId: 'durable-memory', kind: 'text',
    data: { text: 'Original: ' + raw.uri }, producedBy: { source: 'compaction-artifact' } }) as RunResourceEntry;
  expect(await readRunResource(raw.uri)).not.toBeNull();
  expect(await readRunResource(summary.uri)).not.toBeNull();
  await deleteRunResources('durable-memory');
  expect(await listRunResources('durable-memory')).toEqual([]);
});

describe('URI build/parse', () => {
  it('round-trips', () => {
    const uri = buildRunResourceUri('conv-1', 'abc-123');
    expect(uri).toBe('flujo://run/conv-1/abc-123');
    expect(parseRunResourceUri(uri)).toEqual({ conversationId: 'conv-1', id: 'abc-123' });
  });

  it('rejects foreign and malformed URIs', () => {
    expect(parseRunResourceUri('file:///etc/passwd')).toBeNull();
    expect(parseRunResourceUri('flujo://run/onlyone')).toBeNull();
    expect(parseRunResourceUri('flujo://run/a/b/c')).toBeNull();
    // Path-traversal shaped segments never parse.
    expect(parseRunResourceUri('flujo://run/../evil')).toBeNull();
    expect(parseRunResourceUri('flujo://run/conv/..%2Fescape')).toBeNull();
  });
});

describe('write/read/list round-trip', () => {
  it('stores text and reads it back in MCP contents shape with readBy lineage', async () => {
    const written = await writeRunResource({
      conversationId: 'convA',
      name: 'report',
      mimeType: 'text/markdown',
      kind: 'text',
      data: { text: '# hello' },
      producedBy,
    });
    expect('skipped' in written).toBe(false);
    const entry = written as RunResourceEntry;
    expect(entry.uri).toBe(buildRunResourceUri('convA', entry.id));
    expect(entry.size).toBe(7);

    const read = await readRunResource(entry.uri, { at: 123, source: 'res-ref', nodeId: 'node-2' });
    expect(read).not.toBeNull();
    expect(read!.contents.contents[0]).toMatchObject({ uri: entry.uri, mimeType: 'text/markdown', text: '# hello' });
    // Lineage: the access was appended.
    expect(read!.entry.readBy).toEqual([{ at: 123, source: 'res-ref', nodeId: 'node-2' }]);

    const listed = await listRunResources('convA');
    expect(listed.map((e) => e.id)).toContain(entry.id);
    expect(await findRunResourceByName('convA', 'report')).toMatchObject({ id: entry.id });
  });

  it('stores binary as base64 and serves it back as a blob', async () => {
    const payload = Buffer.from([0, 1, 2, 250, 251, 252]).toString('base64');
    const written = await writeRunResource({
      conversationId: 'convA',
      mimeType: 'image/png',
      kind: 'image',
      data: { base64: payload },
      producedBy: { source: 'tool-result', server: 'srv', toolName: 'shot', toolCallId: 'call1' },
    });
    const entry = written as RunResourceEntry;
    expect(entry.size).toBe(6);
    const read = await readRunResource(entry.uri);
    expect(read!.contents.contents[0]).toMatchObject({ mimeType: 'image/png', blob: payload });
    // No access arg → no lineage append.
    expect(read!.entry.readBy).toEqual([]);
  });

  it('reads exact byte pages without hydrating the complete resource', async () => {
    const payload = '0123456789abcdefghijklmnopqrstuvwxyz';
    const written = await writeRunResource({
      conversationId: 'convRange',
      mimeType: 'text/plain',
      kind: 'text',
      data: { text: payload },
      producedBy,
    }) as RunResourceEntry;

    const page = await readRunResourceRange(
      written.uri,
      10,
      19,
      { at: 456, source: 'res-ref' },
    );
    expect(page).not.toBeNull();
    expect(page!.data.toString('utf8')).toBe('abcdefghij');
    expect(page).toMatchObject({ start: 10, end: 19, total: payload.length });
    expect((await listRunResources('convRange'))[0].readBy).toContainEqual({
      at: 456,
      source: 'res-ref',
    });
  });

  it('unknown uri reads as null', async () => {
    expect(await readRunResource(buildRunResourceUri('convA', 'no-such-id'))).toBeNull();
    expect(await readRunResource('flujo://run/never-seen-conv/no-such-id')).toBeNull();
  });
});

describe('capture → durable reload → read_resource round-trip (#368)', () => {
  it('reads the exact substituted payload after a cold reload and keeps conversation authorization', async () => {
    const conversationId = 'capture-resume-conv';
    const originalText = 'durable tool output '.repeat(20);
    const result: CallToolResult = { content: [{ type: 'text', text: originalText }] };
    const captured = await captureToolResult({
      conversationId,
      server: 'filesystem',
      toolName: 'read_file',
      toolCallId: 'call-capture-resume',
      result,
      settings: {
        ...DEFAULT_RUN_RESOURCE_SETTINGS,
        textThresholdChars: 10,
        replaceLargeTextWithStub: true,
      },
    });

    expect(captured.captured).toHaveLength(1);
    const marker = (captured.result.content[0] as { text?: string }).text ?? '';
    const uri = marker.match(/flujo:\/\/run\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+/)?.[0];
    expect(uri).toBe(captured.captured[0].uri);
    expect(parseRunResourceUri(uri!)).toEqual({
      conversationId,
      id: captured.captured[0].id,
    });

    // Simulate process-memory loss at a resume boundary. Pointing the store at
    // the same durable directory clears its in-memory index cache.
    _setRunResourcesDirForTests(tmpDir);

    const resumed = await executeRunResourceTool(
      READ_RESOURCE_TOOL_NAME,
      { uri },
      { conversationId },
    );
    expect(resumed).toMatchObject({ success: true, data: { uri, content: originalText } });

    const denied = await executeRunResourceTool(
      READ_RESOURCE_TOOL_NAME,
      { uri },
      { conversationId: 'different-conversation' },
    );
    expect(denied.success).toBe(false);
    expect(denied.error).toContain('not part of this run');
  });
});

describe('cross-conversation promotion', () => {
  it('copies binary bytes into the parent scope and exposes a validated local path', async () => {
    const payloadBytes = Buffer.from([0, 1, 2, 3, 250, 251, 252]);
    const source = await writeRunResource({
      conversationId: 'child-media',
      mimeType: 'video/mp4',
      kind: 'blob',
      data: { base64: payloadBytes.toString('base64') },
      producedBy: { source: 'model-output', nodeId: 'video-node' },
    }) as RunResourceEntry;

    const promoted = await copyRunResourceToConversation({
      uri: source.uri,
      conversationId: 'parent-media',
      producedBy: { source: 'capture', nodeId: 'subflow-node' },
    }) as RunResourceEntry;

    expect(promoted.uri).not.toBe(source.uri);
    expect(promoted.conversationId).toBe('parent-media');
    expect(promoted).toMatchObject({ mimeType: 'video/mp4', kind: 'blob', size: payloadBytes.length });
    expect(promoted.origin).toEqual({ server: 'flujo', uri: source.uri });

    const parentRead = await readRunResource(promoted.uri);
    expect((parentRead!.contents.contents[0] as { blob?: string }).blob).toBe(payloadBytes.toString('base64'));

    const localPath = await getRunResourceLocalPath(promoted.uri);
    expect(localPath).not.toBeNull();
    expect(path.isAbsolute(localPath!)).toBe(true);
    expect(path.extname(localPath!)).toBe('.mp4');
    expect(await fs.readFile(localPath!)).toEqual(payloadBytes);
  });

  it('returns null for malformed, missing, and payload-less resources', async () => {
    expect(await getRunResourceLocalPath('file:///tmp/not-a-run-resource')).toBeNull();
    expect(await getRunResourceLocalPath(buildRunResourceUri('missing-conv', 'missing-id'))).toBeNull();
    const link = await writeRunResource({
      conversationId: 'parent-media',
      kind: 'link',
      producedBy: { source: 'mcp-link', server: 'srv' },
      origin: { server: 'srv', uri: 'srv://remote/item' },
    }) as RunResourceEntry;
    expect(await getRunResourceLocalPath(link.uri)).toBeNull();
  });
});

describe('named overwrite', () => {
  it('replaces the previous entry with the same name (last write wins)', async () => {
    const first = await writeRunResource({
      conversationId: 'convB', name: 'artifact', kind: 'text', data: { text: 'v1' }, producedBy,
    }) as RunResourceEntry;
    const second = await writeRunResource({
      conversationId: 'convB', name: 'artifact', kind: 'text', data: { text: 'v2' }, producedBy,
    }) as RunResourceEntry;

    const listed = await listRunResources('convB');
    expect(listed.filter((e) => e.name === 'artifact')).toHaveLength(1);
    expect((await findRunResourceByName('convB', 'artifact'))!.id).toBe(second.id);
    // The stale entry (and payload) is gone.
    expect(await readRunResource(first.uri)).toBeNull();
    const read = await readRunResource(second.uri);
    expect(read!.contents.contents[0]).toMatchObject({ text: 'v2' });
  });
});

describe('how much a chat may keep', () => {
  it('has no limit of its own, for one result or for all of a chat', async () => {
    const index = path.join(tmpDir, 'convD', 'index.json');
    const first = await writeRunResource({ conversationId: 'convD', kind: 'text', data: { text: 'first' }, producedBy }) as RunResourceEntry;
    await fs.writeFile(index, JSON.stringify([{ ...first, size: 10 * 1024 ** 3 }]));
    _setRunResourcesDirForTests(tmpDir);
    const text = 'y'.repeat(51 * 1024 * 1024);
    expect(await writeRunResource({ conversationId: 'convD', kind: 'text', data: { text }, producedBy })).toMatchObject({ size: text.length });
    expect(await listRunResources('convD')).toHaveLength(2);
  });

  it('says so when the disk is full, leaves nothing half-written, and stores again as soon as there is room', async () => {
    const input = { conversationId: 'convC', kind: 'text' as const, data: { text: 'whole' }, producedBy };
    const actualWrite = fs.writeFile.bind(fs);
    const write = jest.spyOn(fs, 'writeFile').mockImplementationOnce(async (file) => {
      await actualWrite(file, 'who');
      throw Object.assign(new Error('full'), { code: 'ENOSPC' });
    });
    expect(await writeRunResource(input)).toEqual({ skipped: 'disk-full' });
    expect((await fs.readdir(path.join(tmpDir, 'convC'))).filter(name => name.endsWith('.dat'))).toEqual([]);
    expect(await writeRunResource(input)).toMatchObject({ size: 5 });
    write.mockRestore();
  });

  it('waits for a moment when the machine is busy', async () => {
    const write = jest.spyOn(fs, 'writeFile').mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EMFILE' }));
    expect(await writeRunResource({ conversationId: 'convE', kind: 'text', data: { text: 'kept' }, producedBy })).toMatchObject({ size: 4 });
    write.mockRestore();
  });
});

describe('path safety', () => {
  it('refuses unsafe conversation ids', async () => {
    await expect(writeRunResource({
      conversationId: '../escape', kind: 'text', data: { text: 'x' }, producedBy,
    })).rejects.toThrow(/Unsafe run-resource/);
    await expect(listRunResources('a/b')).rejects.toThrow(/Unsafe run-resource/);
    await expect(deleteRunResources('..')).rejects.toThrow(/Unsafe run-resource/);
  });
});

describe('link entries', () => {
  it('stores a payload-less link pointing at its origin', async () => {
    const written = await writeRunResource({
      conversationId: 'convF', kind: 'link', mimeType: 'text/csv',
      producedBy: { source: 'mcp-link', server: 'srv', toolName: 't', toolCallId: 'c1' },
      origin: { server: 'srv', uri: 'srv://data/table.csv' },
    }) as RunResourceEntry;
    expect(written.size).toBe(0);
    const read = await readRunResource(written.uri);
    expect((read!.contents.contents[0] as { text?: string }).text).toContain('srv://data/table.csv');
  });
});

describe('listAllRunResources + delete', () => {
  it('lists across conversations newest-first and delete is idempotent', async () => {
    const all = await listAllRunResources();
    expect(all.length).toBeGreaterThan(0);
    // Newest-first ordering.
    for (let i = 1; i < all.length; i++) {
      expect(all[i - 1].createdAt).toBeGreaterThanOrEqual(all[i].createdAt);
    }

    await deleteRunResources('convA');
    expect(await listRunResources('convA')).toHaveLength(0);
    await expect(deleteRunResources('convA')).resolves.toBeUndefined(); // idempotent
    // The directory is gone from disk.
    await expect(fs.access(path.join(tmpDir, 'convA'))).rejects.toThrow();
  });
});

it('refuses a ranged payload substituted with a directory before any descriptor read', async () => {
  const entry = await writeRunResource({ conversationId: 'nonregular_range', mimeType: 'text/plain', kind: 'text',
    data: { text: 'retained resource' }, producedBy }) as RunResourceEntry;
  const file = path.join(tmpDir, 'nonregular_range', `${entry.id}.dat`);
  const originalOpen = fs.open.bind(fs);
  const reads: jest.Mock[] = [];
  let swapped = false;
  jest.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
    if (String(args[0]) === file && !swapped) {
      swapped = true;
      await fs.unlink(file);
      await fs.mkdir(file);
    }
    const handle = await originalOpen(...args);
    if (String(args[0]) === file) {
      const read = jest.fn(handle.read.bind(handle));
      handle.read = read;
      reads.push(read);
    }
    return handle;
  });
  try {
    expect(await readRunResourceRange(entry.uri, 0, 4)).toBeNull();
    expect(swapped).toBe(true);
    expect(reads.every(read => read.mock.calls.length === 0)).toBe(true);
  } finally { jest.restoreAllMocks(); }
});

describe('takeRunResourcesAlong + runResourceUriInChat + copyFileFromPerson', () => {
  it('links payloads at most 16 at once, falls back to copying, skips missing files and archives, resets lineage and strips idempotency receipts', async () => {
    const from = 'copy_source';
    const to = 'copy_dest';
    const kept = await writeRunResource({
      conversationId: from, idempotencyKey: 'effect-1', name: 'doc.txt', mimeType: 'text/plain',
      kind: 'text', data: { text: 'hello world' }, producedBy: { source: 'user-input' },
    }) as RunResourceEntry;
    await executeRunResourceTool(READ_RESOURCE_TOOL_NAME, { uri: kept.uri, expected_sha256: kept.sha256 }, { conversationId: from });

    const missing = await writeRunResource({
      conversationId: from, kind: 'text', data: { text: 'vanished' }, producedBy,
    }) as RunResourceEntry;
    await fs.unlink(path.join(tmpDir, from, `${missing.id}.dat`));

    const linkEntry = await writeRunResource({
      conversationId: from, kind: 'link', mimeType: 'text/csv',
      producedBy: { source: 'mcp-link', server: 'srv' }, origin: { server: 'srv', uri: 'srv://csv' },
    }) as RunResourceEntry;

    await writeRunResource({
      conversationId: from, name: 'context-archive-1', idempotencyKey: 'context-archive-1',
      mimeType: 'application/json', kind: 'text', data: { text: '[]' },
      producedBy: { source: 'compaction-artifact' },
    });

    const batchIds: string[] = [];
    for (let i = 0; i < 24; i++) {
      const item = await writeRunResource({
        conversationId: from, kind: 'text', data: { text: `item-${i}` }, producedBy,
      }) as RunResourceEntry;
      batchIds.push(item.id);
    }

    let inFlight = 0;
    let peak = 0;
    const realLink = fs.link.bind(fs);
    const linkSpy = jest.spyOn(fs, 'link').mockImplementation(async (src, dst) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      try {
        await new Promise(resolve => setImmediate(resolve));
        if (String(src).endsWith(`${batchIds[0]}.dat`)) {
          throw Object.assign(new Error('cross-device'), { code: 'EXDEV' });
        }
        return await realLink(src, dst);
      } finally {
        inFlight -= 1;
      }
    });

    try {
      const taken = await takeRunResourcesAlong(from, to);
      expect(peak).toBeLessThanOrEqual(16);
      expect(taken.has(kept.id)).toBe(true);
      expect(taken.has(linkEntry.id)).toBe(true);
      expect(taken.has(missing.id)).toBe(false);
    } finally {
      linkSpy.mockRestore();
    }

    const copiedEntries = await listRunResources(to);
    expect(copiedEntries.some(e => e.producedBy.source === 'compaction-artifact')).toBe(false);
    expect(copiedEntries.some(e => e.id === missing.id)).toBe(false);

    const copiedKept = copiedEntries.find(e => e.id === kept.id)!;
    expect(copiedKept.uri).toBe(buildRunResourceUri(to, kept.id));
    expect(copiedKept.readBy).toEqual([]);
    expect(copiedKept.verifications).toEqual([]);
    expect(copiedKept.idempotencyKey).toBeUndefined();
    expect(copiedKept.effectFingerprint).toBeUndefined();

    // EXDEV fallback copied batchIds[0] intact
    const fallbackRead = await readRunResource(buildRunResourceUri(to, batchIds[0]));
    expect(fallbackRead?.contents.contents[0]).toMatchObject({ text: 'item-0' });

    // Later write in `to` with the same idempotencyKey neither returns `copiedKept` nor throws RunResourceIdempotencyError
    const freshWrite = await writeRunResource({
      conversationId: to, idempotencyKey: 'effect-1', name: 'other.txt', mimeType: 'text/plain',
      kind: 'text', data: { text: 'different content in copy' }, producedBy: { source: 'user-input' },
    }) as RunResourceEntry;
    expect(freshWrite.id).not.toBe(copiedKept.id);
    expect((await readRunResource(freshWrite.uri))?.contents.contents[0]).toMatchObject({ text: 'different content in copy' });

    // copyFileFromPerson returns the existing entry in `to` without storing a second one
    const beforeCount = (await listRunResources(to)).length;
    const reused = await copyFileFromPerson(kept.uri, to) as RunResourceEntry;
    expect(reused.id).toBe(kept.id);
    expect(reused.uri).toBe(buildRunResourceUri(to, kept.id));
    expect(await listRunResources(to)).toHaveLength(beforeCount);

    // runResourceUriInChat resolves to `to` when `to` has the id, and leaves unrelated chats untouched
    expect(await runResourceUriInChat(kept.uri, to)).toBe(buildRunResourceUri(to, kept.id));
    expect(await runResourceUriInChat(kept.uri, 'unrelated_chat')).toBe(kept.uri);
  });
});
