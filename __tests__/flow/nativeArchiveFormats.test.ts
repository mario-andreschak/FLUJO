import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ModelTurnSnapshot } from '@/shared/types/modelTurn';
import { _setModelTurnArchiveDirForTests, archiveModelDispatch, readModelTurnSnapshot } from '@/backend/execution/flow/modelTurnArchive';
import { assertNativeArchiveFormat } from '@/backend/execution/flow/handlers/nativeSavedOrigin';
import { writeFormerTurn, type FormerDispatch } from './fixtures/formerModelTurnArchive';

const dispatch: FormerDispatch = { id: 'native-dispatch', timestamp: 1, conversationId: 'native-format', runId: 'native-run',
  nodeId: 'native-node', modelId: 'native-model', modelName: 'offline', adapter: 'claude-cli',
  operation: 'query', attempt: 1, canonicalMessages: [], genericWire: [], sdkRequest: { saved: true } };

describe('the archive version of a native Original', () => {
  let directory: string;
  let previous: string | undefined;
  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'native-archive-formats-'));
    previous = _setModelTurnArchiveDirForTests(directory);
  });
  afterEach(async () => {
    _setModelTurnArchiveDirForTests(previous);
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const read = () => readModelTurnSnapshot(dispatch.conversationId, dispatch.id);
  const accepts = (snapshot: ModelTurnSnapshot | undefined) => ([undefined, 1, 2, 3] as const).filter(version => {
    try { assertNativeArchiveFormat(snapshot, version); return true; } catch { return false; }
  });

  it('accepts a request only under the version it was saved with', async () => {
    await archiveModelDispatch({ ...dispatch });
    expect(accepts(await read())).toEqual([3]);
  });
  it.each([[1, [undefined, 1]], [2, [2]]] as const)('still accepts requests of version %i', async (version, accepted) => {
    await writeFormerTurn(directory, dispatch, version);
    expect(accepts(await read())).toEqual(accepted);
  });
  it('accepts no request whose own version differs, and none that is missing', async () => {
    await writeFormerTurn(directory, dispatch, 2);
    const snapshot = (await read())!;
    expect(accepts({ ...snapshot, entry: { ...snapshot.entry, archiveVersion: 1 } })).toEqual([]);
    expect(accepts(undefined)).toEqual([]);
  });
  it.each(['conversationId', 'id'] as const)('refuses a request that belongs to another %s', async key => {
    await writeFormerTurn(directory, { ...dispatch, [key]: 'another' }, 2);
    const from = key === 'id' ? path.join(directory, dispatch.conversationId, 'another.v2.json.gz')
      : path.join(directory, 'another', `${dispatch.id}.v2.json.gz`);
    const to = path.join(directory, dispatch.conversationId, `${dispatch.id}.v2.json.gz`);
    await fs.mkdir(path.dirname(to), { recursive: true });
    await fs.rename(from, to);
    await expect(read()).rejects.toThrow('belongs to another chat');
  });
});
