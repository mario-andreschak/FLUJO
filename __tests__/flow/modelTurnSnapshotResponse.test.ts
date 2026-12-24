import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { gzipSync, gunzipSync } from 'zlib';
import { prepareModelTurnSnapshotResponse } from '@/backend/execution/flow/modelTurnSnapshotResponse';
import { getModelTurnArchiveReadDiagnostics, withModelTurnArchiveRead } from '@/backend/execution/flow/modelTurnArchiveReadBudget';

const identity = { version: 2 as const, conversationId: 'conversation', dispatchId: 'dispatch' };
const snapshot = (history = 'original') => JSON.stringify({ version: 2,
  entry: { id: identity.dispatchId, conversationId: identity.conversationId, archiveVersion: 2, outcome: 'running' }, history });

describe('snapshot response resource lifetime', () => {
  let directory: string;
  let file: string;
  beforeEach(async () => {
    directory = await fs.mkdtemp(join(tmpdir(), 'snapshot-response-'));
    file = join(directory, 'snapshot.gz');
    await fs.writeFile(file, gzipSync(snapshot()));
  });
  afterEach(async () => { await fs.rm(directory, { recursive: true, force: true }); });

  const prepare = async (signal?: AbortSignal) => prepareModelTurnSnapshotResponse(await fs.open(file, 'r'), identity, 'completed', signal);

  it('gives its place back once the answer is ready, so clients that never read hold up nobody', async () => {
    const bodies = await Promise.all(Array.from({ length: 200 }, () => withModelTurnArchiveRead(() => prepare())));
    expect(getModelTurnArchiveReadDiagnostics()).toEqual({ activeReads: 0, waitingReads: 0, reservedJsonAllocationBytes: 0 });
    await Promise.all(bodies.map(body => body.cancel()));
  });

  it('preserves response JSON', async () => {
    const body = await withModelTurnArchiveRead(() => prepare());
    expect(await new Response(body).json()).toEqual({ ...JSON.parse(snapshot()), entry: { ...JSON.parse(snapshot()).entry, outcome: 'completed' } });
  });

  it('errors an unread response with the original abort reason and closes its descriptor', async () => {
    const controller = new AbortController();
    const handle = await fs.open(file, 'r');
    const prepared = await prepareModelTurnSnapshotResponse(handle, identity, undefined, controller.signal);
    const reason = new Error('client disconnected');
    controller.abort(reason);
    await expect(prepared.getReader().read()).rejects.toBe(reason);
    expect(handle.fd).toBe(-1);
  });

  it('rejects in-place mutation before the first emitted byte', async () => {
    const prepared = await prepare();
    await fs.writeFile(file, gzipSync(snapshot('changed')));
    await expect(prepared.getReader().read()).rejects.toMatchObject({ code: 'MODEL_TURN_ARCHIVE_CHANGED' });
  });

  it('rejects mutation between pulls before publishing another buffered chunk', async () => {
    await fs.writeFile(file, gzipSync(snapshot('x'.repeat(2 * 1024 * 1024))));
    const prepared = await prepare();
    const reader = prepared.getReader();
    expect((await reader.read()).done).toBe(false);
    await fs.writeFile(file, gzipSync(snapshot('changed')));
    await expect(reader.read()).rejects.toMatchObject({ code: 'MODEL_TURN_ARCHIVE_CHANGED' });
  });

  it('reads the original held revision after its pathname is replaced', async () => {
    const prepared = await prepare();
    const replacement = join(directory, 'replacement.gz');
    await fs.writeFile(replacement, gzipSync(snapshot('replacement')));
    // Windows forbids rename-over-open-file; move the original aside first.
    // POSIX exercises the atomic replacement and detached-inode case.
    if (process.platform === 'win32') await fs.rename(file, join(directory, 'original.gz'));
    await fs.rename(replacement, file);
    if (process.platform === 'win32') {
      // Windows changes the held file's ctime on rename. Fail closed rather
      // than treating that event as indistinguishable from an in-place write.
      await expect(prepared.getReader().read()).rejects.toMatchObject({ code: 'MODEL_TURN_ARCHIVE_CHANGED' });
    } else expect((await new Response(prepared).json()).history).toBe('original');
    expect(JSON.parse(gunzipSync(await fs.readFile(file)).toString()).history).toBe('replacement');
  });

  it('closes the descriptor when validation fails before headers', async () => {
    await fs.writeFile(file, gzipSync('{"version":2,"entry":'));
    const handle = await fs.open(file, 'r');
    await expect(prepareModelTurnSnapshotResponse(handle, identity)).rejects.toThrow();
    expect(handle.fd).toBe(-1);
  });

  it('answers and frees its place also when the file does not close cleanly', async () => {
    const handle = await fs.open(file, 'r');
    const close = handle.close.bind(handle);
    jest.spyOn(handle, 'close').mockImplementation(async () => { await close(); throw new Error('close failure'); });
    const body = await withModelTurnArchiveRead(() => prepareModelTurnSnapshotResponse(handle, identity));
    await expect(new Response(body).json()).resolves.toMatchObject({ history: 'original' });
    expect(handle.fd).toBe(-1);
    expect(getModelTurnArchiveReadDiagnostics().activeReads).toBe(0);
  });
});
