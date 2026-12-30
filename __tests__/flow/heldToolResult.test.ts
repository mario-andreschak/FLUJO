/** A long tool result that cannot be stored for a moment: its middle stays readable, and it is stored once there is room. */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  _setRunResourcesDirForTests, deleteRunResources, listRunResources, readRunResource, readRunResourceBounded, readRunResourceRange,
} from '@/backend/services/runResources';
import { boundToolResult } from '@/backend/services/runResources/boundToolResult';
import { heldTextOf } from '@/backend/services/runResources/heldTexts';
import { searchStoredTextResource } from '@/backend/services/runResources/searchStoredText';
import { DEFAULT_RUN_RESOURCE_SETTINGS } from '@/shared/types/runResources';
import { everythingSaved, tryWaitingSavesNow, waitingSaves } from '@/utils/durableSave';
import { ensureWorkspaceDirs, markWorkspaceDeleted, removeWorkspace, runWithWorkspace } from '@/utils/workspace';

const conversationId = 'long-result';
const access = { at: 1, source: 'tool-read' as const };
const text = `START ${'a'.repeat(300_000)} THE MIDDLE ${'b'.repeat(300_000)} END`;

let folder: string;
let before: string;
beforeEach(async () => {
  folder = await fs.mkdtemp(path.join(os.tmpdir(), 'held-tool-result-'));
  before = _setRunResourcesDirForTests(folder);
});
afterEach(async () => {
  jest.restoreAllMocks();
  await deleteRunResources(conversationId);
  _setRunResourcesDirForTests(before);
  await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const refuse = (code: string) => jest.spyOn(fs, 'writeFile').mockRejectedValue(Object.assign(new Error(code), { code }));
const bound = () => boundToolResult({
  conversationId, toolCallId: 'call', content: text, verbatim: true, contextWindow: 200_000,
  settings: { ...DEFAULT_RUN_RESOURCE_SETTINGS, toolResultTruncationEnabled: true },
});

it.each(['ENOSPC', 'EIO'])('reads every part of it while the storage answers %s, and from the disk afterwards', async (code) => {
  const refusal = refuse(code);
  const { content, uri } = await bound();
  expect(content).not.toContain('THE MIDDLE');
  expect(content).toContain(uri);
  expect(waitingSaves()).toEqual([expect.objectContaining({ kind: 'chat', id: conversationId })]);

  const middle = text.indexOf('THE MIDDLE');
  const reads = async () => {
    expect((await listRunResources(conversationId)).map((entry) => entry.uri)).toEqual([uri]);
    expect((await readRunResource(uri!))!.contents.contents[0]).toMatchObject({ text });
    expect((await readRunResourceBounded(uri!, { startChar: middle, maxChars: 10, access }))).toMatchObject({ content: 'THE MIDDLE', truncated: true });
    expect((await readRunResourceRange(uri!, middle, middle + 9))).toMatchObject({ data: Buffer.from('THE MIDDLE'), total: text.length });
    const [entry] = await listRunResources(conversationId);
    expect((await searchStoredTextResource({ entry, text: 'THE MIDDLE', startChar: 0, maxChars: 2_000 })).matches).toHaveLength(1);
  };
  await reads();

  refusal.mockRestore();
  await tryWaitingSavesNow();
  await everythingSaved();
  expect(heldTextOf(conversationId, uri!.split('/').at(-1)!)).toBeUndefined();
  await reads();
});

it('writes nothing any more once the chat is deleted', async () => {
  const refusal = refuse('ENOSPC');
  const { uri } = await bound();
  await deleteRunResources(conversationId);
  refusal.mockRestore();
  await everythingSaved();
  expect(await readRunResource(uri!)).toBeNull();
  expect(await fs.readdir(folder)).toEqual([]);
});

it('is not kept in memory once the workspace is removed for good', async () => {
  const workspace = `held-tool-result-${process.pid}`;
  await runWithWorkspace(workspace, async () => {
    await ensureWorkspaceDirs();
    refuse('ENOSPC');
    const id = (await bound()).uri!.split('/').at(-1)!;
    expect(heldTextOf(conversationId, id)).toBeDefined();
    jest.restoreAllMocks();
    await markWorkspaceDeleted(workspace);
    await removeWorkspace(workspace);
    await everythingSaved();
    expect(heldTextOf(conversationId, id)).toBeUndefined();
  });
});
