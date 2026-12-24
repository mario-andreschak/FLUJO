import { promises as fs, createWriteStream } from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { createGzip, gzipSync, gunzipSync } from 'zlib';
import { spawnSync } from 'child_process';
import * as workspaceAdmission from '@/backend/services/workspace/workspaceMutationGate';
import {
  _setModelTurnArchiveDirForTests, updateModelDispatchOutcome,
} from '@/backend/execution/flow/modelTurnArchive';
import {
  getModelTurnArchiveReadDiagnostics, withModelTurnArchiveRead,
} from '@/backend/execution/flow/modelTurnArchiveReadBudget';
import { occupyEveryPlace } from '../helpers/occupyEveryPlace';

// Preserve real admission and ownership behavior, while exposing a replaceable
// ownership assertion for the explicit publication-failure injection below.
jest.mock('@/backend/services/workspace/workspaceMutationGate', () => ({
  __esModule: true,
  ...jest.requireActual('@/backend/services/workspace/workspaceMutationGate'),
}));

describe('legacy model-turn outcome allocation bounds', () => {
  let root: string;
  let previous: string | undefined;
  const legacy = () => ({ version: 1, entry: { id: 'dispatch', conversationId: 'conversation', archiveVersion: 1,
    outcome: 'running', attempt: 1 }, canonicalMessages: [{ id: 'history', role: 'user', content: 'retained á🌍 history' }],
    genericWire: [], sdkRequest: {}, media: [{ id: 'media', sha256: 'a'.repeat(64), byteLength: 3 }] });
  const filename = () => path.join(root, 'conversation', 'dispatch.json.gz');
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-legacy-outcome-'));
    previous = _setModelTurnArchiveDirForTests(root);
    await fs.mkdir(path.join(root, 'conversation'));
    await fs.writeFile(filename(), gzipSync(JSON.stringify(legacy())));
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    _setModelTurnArchiveDirForTests(previous);
    await fs.rm(root, { recursive: true, force: true });
    expect(getModelTurnArchiveReadDiagnostics().activeReads).toBe(0);
  });

  it.each(['{"entry":{"outcome":"running"},"history":[1,]}', 'not gzip'])('leaves malformed legacy archives unchanged and removes partial output: %s', async text => {
    const before = text === 'not gzip' ? Buffer.from(text) : gzipSync(text);
    await fs.writeFile(filename(), before);
    await expect(updateModelDispatchOutcome('conversation', 'dispatch', 'completed')).rejects.toThrow();
    expect(await fs.readFile(filename())).toEqual(before);
    expect(await fs.readdir(path.dirname(filename()))).toEqual(['dispatch.json.gz']);
  });

  it('preserves original legacy history after an atomic replacement failure and removes the temporary stream', async () => {
    const before = await fs.readFile(filename());
    const rename = fs.rename.bind(fs);
    jest.spyOn(fs, 'rename').mockImplementation(async (source, target) => {
      if (String(target) === filename()) throw new Error('Injected archive replacement failure');
      return rename(source, target);
    });
    await expect(updateModelDispatchOutcome('conversation', 'dispatch', 'completed')).rejects.toThrow('Injected archive replacement failure');
    expect(await fs.readFile(filename())).toEqual(before);
    expect(await fs.readdir(path.dirname(filename()))).toEqual(['dispatch.json.gz']);
  });

  it('refuses publication when workspace ownership is lost after the streamed rewrite', async () => {
    const before = await fs.readFile(filename());
    const realAssert = workspaceAdmission.assertWorkspaceMutationOwned;
    const lost = new Error('Workspace ownership lost before archive publication');
    let assertions = 0;
    jest.spyOn(workspaceAdmission, 'assertWorkspaceMutationOwned').mockImplementation(async () => {
      if (++assertions === 2) throw lost;
      await realAssert();
    });
    await expect(updateModelDispatchOutcome('conversation', 'dispatch', 'completed')).rejects.toBe(lost);
    expect(assertions).toBe(2);
    expect(await fs.readFile(filename())).toEqual(before);
    expect(await fs.readdir(path.dirname(filename()))).toEqual(['dispatch.json.gz']);
  });

  it('waits for its turn and then marks the outcome', async () => {
    const before = await fs.readFile(filename());
    const active = await occupyEveryPlace(held => withModelTurnArchiveRead(() => held), () => getModelTurnArchiveReadDiagnostics().waitingReads);
    const update = updateModelDispatchOutcome('conversation', 'dispatch', 'error');
    await new Promise(resolve => setImmediate(resolve));
    expect(await fs.readFile(filename())).toEqual(before);
    await active.release();
    await update;
    const updated = JSON.parse(gunzipSync(await fs.readFile(filename())).toString('utf8'));
    expect(updated).toEqual({ ...legacy(), entry: { ...legacy().entry, outcome: 'error' } });
  });

  it('retains its permit through the atomic write and releases it after durable replacement', async () => {
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    const rename = fs.rename.bind(fs);
    jest.spyOn(fs, 'rename').mockImplementation(async (...args) => { entered(); await held; return rename(...args); });
    const update = updateModelDispatchOutcome('conversation', 'dispatch', 'cancelled');
    try { await started; expect(getModelTurnArchiveReadDiagnostics().activeReads).toBe(1); }
    finally { release(); await update; }
    expect(getModelTurnArchiveReadDiagnostics().activeReads).toBe(0);
    expect(JSON.parse(gunzipSync(await fs.readFile(filename())).toString()).entry.outcome).toBe('cancelled');
  });

  it('does not reserve a transcript inspection slot for a v2 companion outcome', async () => {
    const value = { ...legacy(), version: 2, entry: { ...legacy().entry, archiveVersion: 2 } };
    const bytes = gzipSync(JSON.stringify(value));
    await fs.writeFile(path.join(root, 'conversation', 'dispatch.v2.json.gz'), bytes);
    const active = await occupyEveryPlace(held => withModelTurnArchiveRead(() => held), () => getModelTurnArchiveReadDiagnostics().waitingReads);
    try { await updateModelDispatchOutcome('conversation', 'dispatch', 'completed'); }
    finally { await active.release(); }
    expect(await fs.readFile(path.join(root, 'conversation', 'dispatch.v2.json.gz'))).toEqual(bytes);
    expect(JSON.parse(await fs.readFile(path.join(root, 'conversation', 'dispatch.outcome.json'), 'utf8')).outcome).toBe('completed');
  });

  it('marks the outcome of a real 96 MiB history again and again in a 128 MiB heap child', async () => {
    const value = legacy();
    value.canonicalMessages[0].content = '__PRESSURE_CONTENT__';
    const [prefix, suffix] = JSON.stringify(value).split('__PRESSURE_CONTENT__');
    async function* chunks() {
      yield Buffer.from(prefix);
      const chunk = Buffer.alloc(64 * 1024, 'x');
      for (let bytes = 0; bytes < 96 * 1024 * 1024; bytes += chunk.length) yield chunk;
      yield Buffer.from(suffix);
    }
    await pipeline(Readable.from(chunks()), createGzip(), createWriteStream(filename()));
    const allowed = ['SystemRoot', 'WINDIR', 'PATH', 'HOME', 'USERPROFILE', 'TEMP', 'TMP', 'TMPDIR'];
    const env = Object.fromEntries(allowed.filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]!])) as NodeJS.ProcessEnv;
    const result = spawnSync(process.execPath, ['--max-old-space-size=128', '--expose-gc',
      path.join(__dirname, 'fixtures', 'model-turn-legacy-outcome-child.cjs'), root],
    { env, encoding: 'utf8', timeout: 45_000, maxBuffer: 128 * 1024, windowsHide: true });
    expect({ status: result.status, error: result.error?.message, stderr: result.stderr }).toEqual({ status: 0, error: undefined, stderr: '' });
    const report = JSON.parse(result.stdout.trim());
    expect(report).toMatchObject({ attempts: 6, activeReads: 0, outcome: 'completed' });
    expect(report.peakRss).toBeLessThan(512 * 1024 * 1024);
  }, 60_000);
});
