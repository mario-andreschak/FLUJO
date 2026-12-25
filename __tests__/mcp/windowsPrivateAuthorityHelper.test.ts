import { EventEmitter } from 'node:events';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// One Windows permission helper answers many inspections: starting one for each made a single
// resource listing of a protected FLUJO take half a minute (about a hundred PowerShell starts).
type Native = typeof import('@/backend/services/security/windowsPrivateAuthority');
type Request = { id: number; filenames: string[] };
type Answer = (request: Request, helper: Helper) => void;

const files = [path.resolve('synthetic-private', 'owner.json')];
const records = (request: Request, tag = 'acl') => [...request.filenames.map(filename => `${filename}:${tag}`), `root:${tag}`];
const evidence: Answer = (request, helper) => helper.say({ id: request.id, schemaVersion: 1, records: records(request) });
const silence: Answer = () => undefined;

class Helper extends EventEmitter {
  readonly lines: string[] = [];
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly unref = jest.fn();
  readonly kill = jest.fn(() => { setImmediate(() => this.emit('close', null, 'SIGTERM')); return true; });
  readonly stdin = Object.assign(new EventEmitter(), {
    write: (line: string) => { this.lines.push(line); setImmediate(() => answer(JSON.parse(line) as Request, this)); return true; },
  });
  say(value: unknown) { this.stdout.emit('data', Buffer.from(typeof value === 'string' ? value : `${JSON.stringify(value)}\n`)); }
}

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
let savedSystemRoot: string | undefined;
let answer: Answer;
let helpers: Helper[];
let native: Native;
const stamp = (filenames: string | string[] = files, signal?: AbortSignal) => native.windowsPrivateAuthorityStampAsync(filenames, signal);
const failure = (work: Promise<unknown>) => work.then(() => 'passed', (error: { nativeFailure: string; transient: boolean }) => [error.nativeFailure, error.transient]);

beforeEach(async () => {
  savedSystemRoot = process.env.SystemRoot;
  process.env.SystemRoot = path.resolve('synthetic-system');
  Object.defineProperty(process, 'platform', { ...originalPlatform, value: 'win32' });
  answer = evidence;
  helpers = [];
  jest.spyOn(fs.promises, 'stat').mockResolvedValue({ isFile: () => true } as fs.Stats);
  jest.spyOn(childProcess, 'spawn').mockImplementation(() => {
    const helper = new Helper();
    helpers.push(helper);
    return helper as unknown as childProcess.ChildProcessWithoutNullStreams;
  });
  await jest.isolateModulesAsync(async () => { native = await import('@/backend/services/security/windowsPrivateAuthority'); });
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  Object.defineProperty(process, 'platform', originalPlatform);
  if (savedSystemRoot === undefined) delete process.env.SystemRoot;
  else process.env.SystemRoot = savedSystemRoot;
});

it('one helper answers every inspection in turn, and asks Windows again each time', async () => {
  const first = await stamp();
  for (let round = 0; round < 20; round += 1) await expect(stamp()).resolves.toBe(first);
  expect(helpers).toHaveLength(1);
  expect(helpers[0].lines).toHaveLength(21);
  answer = (request, helper) => helper.say({ id: request.id, schemaVersion: 1, records: records(request, 'changed') });
  await expect(stamp()).resolves.not.toBe(first);
});

it('inspections at the same time never share a helper, and no more helpers start than there are places', async () => {
  const busy = new Set<Helper>();
  answer = (request, helper) => {
    expect(busy.has(helper)).toBe(false);
    busy.add(helper);
    setTimeout(() => { busy.delete(helper); evidence(request, helper); }, 5);
  };
  const { onePerProcessor } = await import('@/utils/waitingLine');
  await expect(Promise.all(Array.from({ length: 200 }, () => stamp()))).resolves.toHaveLength(200);
  expect(helpers.length).toBeLessThanOrEqual(onePerProcessor());
});

it('a file name in any language reaches the helper unharmed, whatever code page Windows uses', async () => {
  const filename = path.resolve('Müller 日本 🙂', 'owner.json');
  await stamp(filename);
  expect(helpers[0].lines[0]).toMatch(/^[\x20-\x7e]+\n$/);
  expect((JSON.parse(helpers[0].lines[0]) as Request).filenames).toEqual([filename]);
});

it.each([
  ['owner-dacl', 'refused', false], ['outsider-access', 'refused', false], ['evidence-bounds', 'refused', false],
  ['native-acl', 'exit', true], ['input', 'exit', true],
] as const)('the native phase "%s" is %s, and the helper goes on', async (phase, expected, transient) => {
  answer = (request, helper) => helper.say({ id: request.id, refused: phase });
  await expect(failure(stamp())).resolves.toEqual([expected, transient]);
  answer = evidence;
  await expect(stamp()).resolves.toMatch(/^[a-f0-9]{64}$/);
  expect(helpers).toHaveLength(1);
});

it.each<[string, Answer]>([
  ['no JSON', (_request, helper) => helper.say('not json\n')],
  ['the answer to another request', (request, helper) => helper.say({ id: request.id + 1, schemaVersion: 1, records: records(request) })],
  ['another schema', (request, helper) => helper.say({ id: request.id, schemaVersion: 2, records: records(request) })],
  ['a file without its folders', (request, helper) => helper.say({ id: request.id, schemaVersion: 1, records: ['alone'] })],
  ['an unknown refusal', (request, helper) => helper.say({ id: request.id, refused: 'because' })],
])('%s is no evidence, and that helper is never asked again', async (_name, wrong) => {
  answer = wrong;
  await expect(failure(stamp())).resolves.toEqual(['evidence', true]);
  expect(helpers[0].kill).toHaveBeenCalled();
  answer = evidence;
  await expect(stamp()).resolves.toMatch(/^[a-f0-9]{64}$/);
  expect(helpers).toHaveLength(2);
});

it('an answer without an end is stopped at its bound', async () => {
  answer = (_request, helper) => helper.say('x'.repeat(6 * 128 * 1024 + 1));
  await expect(failure(stamp())).resolves.toEqual(['bounds', false]);
  expect(helpers[0].kill).toHaveBeenCalled();
});

it('a helper that ends before its first answer is a failure that may pass on a fresh attempt', async () => {
  answer = (_request, helper) => { helper.emit('close', 3221225794, null); };
  await expect(failure(stamp())).resolves.toEqual(['exit', true]);
  expect(helpers).toHaveLength(1);
});

it.each<[string, Answer]>([
  ['ended', (_request, helper) => { helper.emit('close', 1, null); }],
  ['lost its input', (_request, helper) => { helper.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })); }],
])('a helper that %s while it waited is replaced without a failure', async (_name, gone) => {
  const first = await stamp();
  answer = (request, helper) => (helper === helpers[0] ? gone(request, helper) : evidence(request, helper));
  await expect(stamp()).resolves.toBe(first);
  expect(helpers).toHaveLength(2);
});

it('a cancellation ends the helper that works on it, settles after its exit, and leaves the next inspection alone', async () => {
  const controller = new AbortController();
  answer = () => { controller.abort(); };
  let closed = false;
  const work = failure(stamp(files, controller.signal)).then(result => { expect(closed).toBe(true); return result; });
  await new Promise(resolve => { setImmediate(resolve); });
  helpers[0].prependListener('close', () => { closed = true; });
  await expect(work).resolves.toEqual(['cancelled', false]);
  answer = evidence;
  await expect(stamp()).resolves.toMatch(/^[a-f0-9]{64}$/);
  expect(helpers).toHaveLength(2);
});

it('who cancels while waiting for a helper leaves the line without starting or stopping one', async () => {
  const { onePerProcessor } = await import('@/utils/waitingLine');
  const finish: Array<() => void> = [];
  answer = (request, helper) => { finish.push(() => evidence(request, helper)); };
  const working = Array.from({ length: onePerProcessor() }, () => stamp());
  while (finish.length < onePerProcessor()) await new Promise(resolve => { setImmediate(resolve); });
  const controller = new AbortController();
  const waiting = failure(stamp(files, controller.signal));
  await new Promise(resolve => { setImmediate(resolve); });
  controller.abort(new Error('private reason'));
  await expect(waiting).resolves.toEqual(['cancelled', false]);
  finish.forEach(end => end());
  await Promise.all(working);
  expect(helpers).toHaveLength(onePerProcessor());
  for (const helper of helpers) expect(helper.kill).not.toHaveBeenCalled();
});

it('a helper that never answers is ended at the deadline, and one that nobody needs ends by itself', async () => {
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
  const turn = () => new Promise(resolve => { setImmediate(resolve); });
  answer = silence;
  const work = failure(stamp());
  for (let round = 0; round < 5; round += 1) await turn();
  jest.advanceTimersByTime(30_000);
  await expect(work).resolves.toEqual(['deadline', false]);
  answer = evidence;
  await stamp();
  expect(helpers).toHaveLength(2);
  expect(helpers[1].kill).not.toHaveBeenCalled();
  jest.advanceTimersByTime(30_000);
  expect(helpers[1].kill).toHaveBeenCalledTimes(1);
  await stamp();
  expect(helpers).toHaveLength(3);
});

it('a waiting helper never keeps FLUJO running', async () => {
  await stamp();
  expect(helpers[0].unref).toHaveBeenCalled();
});
