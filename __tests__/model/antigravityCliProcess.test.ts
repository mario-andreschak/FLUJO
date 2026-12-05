import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { AntigravityCliRuntime } from '@/backend/services/model/adapters/antigravityCliRuntime';

const mockSpawn = jest.fn();
jest.mock('node:child_process', () => ({ spawn: (...args: unknown[]) => mockSpawn(...args) }));
import { runAntigravityCli, resolveAntigravityCliEntry, prepareAntigravityCliPrompt, readAntigravityCliCommand, parseAntigravityModels } from '@/backend/services/model/adapters/antigravityCliProcess';
import { _resetAntigravitySignInForTests } from '@/backend/services/model/adapters/antigravitySignIn';
import { runWithAccountPrincipal } from '@/backend/services/accounts/context';
import { mutateAccounts } from '@/backend/services/accounts/store';
import { passwordHash } from '../accounts/fixtures';
import { useTemporaryDataDir } from '../accounts/helpers';
jest.mock('node:module', () => ({ createRequire: () => () => ({ findBinary: () => '/official/agy', resolveBinary: async () => '/official/agy', supportedVersion: () => true }) }));

class FakeChild extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed = false;
  kill = jest.fn(() => {
    this.killed = true;
    setImmediate(() => this.emit('close', null));
    return true;
  });
}
const runtime: AntigravityCliRuntime = { home: 'private', workingDirectory: 'neutral', env: { GEMINI_API_KEY: 'private-key' }, account: false, cleanup: async () => {} };
let child: FakeChild;
/** Waits until the CLI runs and FLUJO listens for it to end, however long a busy machine takes to get there. */
async function started(): Promise<void> {
  while (child.listenerCount('close') === 0) await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
}
beforeEach(() => {
  child = new FakeChild();
  mockSpawn.mockReset().mockImplementation(() => { setImmediate(() => child.emit('spawn')); return child; });
});
const run = (signal = new AbortController().signal, onEvent = jest.fn(), prompt = 'hello') => runAntigravityCli({
  runtime, model: 'default', prompt, signal, onEvent,
});

test('native TSV catalogs accept new IDs and reject malformed or duplicate records', () => {
  expect(JSON.parse(parseAntigravityModels('gemini-new-model\tNew Gemini\n'))).toEqual({
    models: [{ id: 'gemini-new-model', name: 'New Gemini' }], entitlementVerified: false,
  });
  for (const invalid of ['', 'unexpected output', 'model\tName\nmodel\tDuplicate', 'bad id\tName']) {
    expect(() => parseAntigravityModels(invalid)).toThrow(/model catalog/);
  }
});

test('resolves the verified native executable and sends large prompts through one JSON stdin record', async () => {
  const binary = await resolveAntigravityCliEntry();
  expect(binary).toBe('/official/agy');
  expect(binary).not.toContain('.cache');
  const prompt = 'long prompt '.repeat(3000);
  let sent = '';
  child.stdin.on('data', chunk => { sent += String(chunk); });
  child.stdin.on('finish', () => {
    child.stdout.write('{"event":"result","result":{"conversation_id":"id","status":"SUCCESS","response":"done"}}\n');
    setImmediate(() => child.emit('close', 0));
  });
  await run(undefined, undefined, prompt);
  const [command, args, options] = mockSpawn.mock.calls[0];
  expect(command).toBe(binary);
  expect(args).toContain('--disable-slash-commands');
  expect(args).toContain('--input-format');
  expect(args).not.toContain('--model');
  expect(args).not.toContain(prompt);
  expect(options).toMatchObject({ shell: false, windowsHide: true, cwd: 'neutral' });
  expect(JSON.parse(sent)).toEqual({ event: 'user', message: { content: prepareAntigravityCliPrompt(prompt) } });
  expect(sent.split('\n')).toHaveLength(2);
});

test('rejects cancellation before creating a child', async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(run(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(mockSpawn).not.toHaveBeenCalled();
});

test('frames conversation text inertly without changing ordinary literal @ content', () => {
  const prepared = prepareAntigravityCliPrompt('/auth\n@/private/token.json literal\\@email.example');
  expect(prepared.startsWith('/')).toBe(false);
  expect(prepared).toContain('@/private/token.json');
  expect(prepared).toContain('literal\\@email.example');
  expect(prepareAntigravityCliPrompt(prepared)).toBe(prepared);
});

test('cancellation of an active child rejects and terminates its process', async () => {
  const controller = new AbortController();
  child.stdin.on('finish', () => controller.abort());
  await expect(run(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(child.kill).toHaveBeenCalled();
});

test('malformed NDJSON terminates the child and never includes raw output in its error', async () => {
  child.stdin.on('finish', () => child.stdout.write('secret-output-that-is-not-json\n'));
  await expect(run()).rejects.toThrow('Antigravity CLI returned malformed stream JSON.');
  expect(child.kill).toHaveBeenCalled();
});

test.each([
  ['OAuth credentials invalid secret-token', /complete Google sign-in/],
  ['Google account requires phone verification secret-token', /Google account eligibility or verification/],
  ['generic failure secret-token', /exited with code 1/],
])('sanitizes nonzero exit diagnostics: %s', async (diagnostic, expected) => {
  child.stdin.on('finish', () => {
    child.stderr.write(diagnostic);
    setImmediate(() => child.emit('close', 1));
  });
  let failure: unknown;
  try { await run(); } catch (error) { failure = error; }
  expect(failure).toBeInstanceOf(Error);
  expect((failure as Error).message).toMatch(expected);
  expect((failure as Error).message).not.toContain('secret-token');
});

test('steering acknowledgement runs only after stdin is accepted', async () => {
  let accepted = false;
  child.stdin.on('data', () => { accepted = true; });
  child.stdin.on('finish', () => { setImmediate(() => child.emit('close', 0)); });
  const started = jest.fn(async () => { expect(accepted).toBe(true); });
  await runAntigravityCli({ runtime, model: 'default', prompt: 'input', signal: new AbortController().signal, onEvent: () => {}, onStarted: started });
  expect(started).toHaveBeenCalledTimes(1);
});

test('explicit deadline terminates a run even when it emitted partial assistant text', async () => {
  child.stdin.on('finish', () => child.stdout.write('{"event":"step_update","step_update":{"conversation_id":"id","step_index":1,"state":"ACTIVE","step_type":"agent_response","text_delta":"partial"}}\n'));
  await expect(runAntigravityCli({ runtime, model: 'default', prompt: 'input', signal: new AbortController().signal, onEvent: () => {}, timeoutMs: 10 })).rejects.toThrow(/deadline exceeded/);
  expect(child.kill).toHaveBeenCalled();
});

test.each(['version', 'models'] as const)('runs %s as a separate closed command without a prompt or stream flags', async command => {
  child.stdin.on('finish', () => {
    child.stdout.write(command === 'version' ? '1.3.3\n' : 'custom\tCustom\n');
    setImmediate(() => child.emit('close', 0));
  });
  const result = await readAntigravityCliCommand(runtime, command);
  const [entry, args, options] = mockSpawn.mock.calls[0];
  expect(options).toMatchObject({ shell: false, windowsHide: true, cwd: 'neutral' });
  if (command === 'version') { expect(entry).toMatch(/agy(?:\.exe)?$/); expect(args).toEqual(['--version']); }
  else { expect(entry).toBe('/official/agy'); expect(args).toEqual(['models']); }
  expect(result).toContain(command === 'version' ? '1.3.3' : 'custom');
});

test('catalog cancellation kills its child and sanitized command failures omit native secrets', async () => {
  const controller = new AbortController();
  child.stdin.on('finish', () => controller.abort());
  await expect(readAntigravityCliCommand(runtime, 'models', controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(child.kill).toHaveBeenCalled();
  child = new FakeChild();
  child.stdin.on('finish', () => { child.stderr.write('private-account-cache-and-token'); setImmediate(() => child.emit('close', 1)); });
  await expect(readAntigravityCliCommand(runtime, 'models')).rejects.toThrow('Antigravity model discovery failed. Check the connection authentication and runtime.');
});

const initLine = (id: string) => JSON.stringify({ event: 'init', conversation_id: id, init: { cwd: 'neutral', tools: [], permission_mode: 'request-review', agent: 'flujo' } }) + '\n';

test('a reopened conversation receives the prompt only after init confirms its identity', async () => {
  let sent = '';
  child.stdin.on('data', chunk => { sent += String(chunk); });
  child.stdin.on('finish', () => {
    child.stdout.write('{"event":"result","result":{"conversation_id":"saved-1","status":"SUCCESS","response":"done"}}\n');
    setImmediate(() => child.emit('close', 0));
  });
  const events: string[] = [];
  const running = runAntigravityCli({ runtime, model: 'default', prompt: 'next question', signal: new AbortController().signal,
    resumeConversationId: 'saved-1', onEvent: event => { events.push(`${event.event}:${sent ? 'sent' : 'held'}`); } });
  await started();
  expect(sent).toBe('');
  child.stdout.write(initLine('saved-1'));
  await running;
  const args = mockSpawn.mock.calls[0][1] as string[];
  expect(args.slice(args.indexOf('--conversation'), args.indexOf('--conversation') + 2)).toEqual(['--conversation', 'saved-1']);
  expect(JSON.parse(sent).message.content).toContain('next question');
  expect(events).toEqual(['init:held', 'result:sent']);
});

test.each([
  ['a new conversation instead of the saved one', () => child.stdout.write(initLine('new-conversation'))],
  ['an exit before init', () => setImmediate(() => child.emit('close', 0))],
])('a missed reopen (%s) sends nothing and reports a resume miss', async (_name, act) => {
  let sent = '';
  child.stdin.on('data', chunk => { sent += String(chunk); });
  const onEvent = jest.fn();
  const running = runAntigravityCli({ runtime, model: 'default', prompt: 'delta only', signal: new AbortController().signal, resumeConversationId: 'saved-1', onEvent });
  await started();
  act();
  await expect(running).rejects.toMatchObject({ name: 'AntigravityResumeMiss' });
  expect(sent).toBe('');
  expect(onEvent).not.toHaveBeenCalled();
});

test('an unsafe saved conversation identity is never passed to the CLI', async () => {
  await expect(runAntigravityCli({ runtime, model: 'default', prompt: 'x', signal: new AbortController().signal, resumeConversationId: '--dangerously-skip-permissions', onEvent: () => {} }))
    .rejects.toMatchObject({ name: 'AntigravityResumeMiss' });
  expect(mockSpawn).not.toHaveBeenCalled();
});

test('a sign-in failure reported only in the result event still gets sign-in guidance', async () => {
  child.stdin.on('finish', () => {
    child.stdout.write('{"event":"result","result":{"conversation_id":"id","status":"ERROR","response":"","error":"authentication required secret-token"}}\n');
    setImmediate(() => child.emit('close', 1));
  });
  const failure = await run().catch((error: Error) => error);
  expect(failure).toBeInstanceOf(Error);
  expect((failure as Error).message).toMatch(/complete Google sign-in/);
  expect((failure as Error).message).not.toContain('secret-token');
});

test.each([
  ['Authentication expired. Please log back in. secret-token', /complete Google sign-in/, false],
  ['network unreachable secret-token', /^Antigravity model discovery failed\. Check the connection authentication and runtime\.$/, true],
])('catalog failure %j is explained without native text', async (diagnostic, expected, transient) => {
  child.stdin.on('finish', () => { child.stderr.write(diagnostic); setImmediate(() => child.emit('close', 1)); });
  const failure = await readAntigravityCliCommand(runtime, 'models').catch((error: Error) => error);
  expect((failure as Error).message).toMatch(expected);
  expect((failure as Error).message).not.toContain('secret-token');
  expect((failure as { transient?: boolean }).transient).toBe(transient);
});

test('rejects an oversized catalog and terminates before retaining more output', async () => {
  child.stdin.on('finish', () => child.stdout.write('x'.repeat(1024 * 1024 + 1)));
  await expect(readAntigravityCliCommand(runtime, 'models')).rejects.toThrow('Antigravity model catalog exceeded its limit.');
  expect(child.kill).toHaveBeenCalled();
});

test('a chosen effort reaches the CLI next to the model, and an unknown level never does', async () => {
  child.stdin.on('finish', () => {
    child.stdout.write('{"event":"result","result":{"conversation_id":"id","status":"SUCCESS","response":"done"}}\n');
    setImmediate(() => child.emit('close', 0));
  });
  await runAntigravityCli({ runtime, model: 'gemini-3.1-pro', effort: 'low', prompt: 'x', signal: new AbortController().signal, onEvent: () => {} });
  const args = mockSpawn.mock.calls[0][1] as string[];
  expect(args.slice(args.indexOf('--model'), args.indexOf('--model') + 4)).toEqual(['--model', 'gemini-3.1-pro', '--effort', 'low']);
  mockSpawn.mockClear();
  await expect(runAntigravityCli({ runtime, model: 'gemini-3.1-pro', effort: '--dangerously-skip-permissions' as 'low', prompt: 'x', signal: new AbortController().signal, onEvent: () => {} }))
    .rejects.toThrow('Unsupported Antigravity effort level.');
  expect(mockSpawn).not.toHaveBeenCalled();
});

describe('runs on the computer\'s Google sign-in (#1478)', () => {
  const account: AntigravityCliRuntime = { ...runtime, env: {}, account: true };
  const google = 'This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.';
  const suspendedRun = (status: 'ERROR' | 'SUCCESS', exitCode: number) => child.stdin.on('finish', () => {
    child.stdout.write(`${JSON.stringify({ event: 'result', result: { conversation_id: 'id', status, response: '',
      error: `generating and executing: PERMISSION_DENIED (code 403): ${google} secret-token person@example.com` } })}\n`);
    setImmediate(() => child.emit('close', exitCode));
  });
  let restore: () => Promise<void>;
  beforeEach(async () => { _resetAntigravitySignInForTests(); ({ restore } = await useTemporaryDataDir()); });
  afterEach(async () => restore());

  test.each([['an error exit', 1], ['a clean exit', 0]])('Google\'s suspension after %s is shown in Google\'s words and stops the next account run before the CLI starts', async (_label, exitCode) => {
    suspendedRun('ERROR', exitCode);
    const failure = await runAntigravityCli({ runtime: account, model: 'default', prompt: 'x', signal: new AbortController().signal, onEvent: () => {} })
      .catch((error: Error) => error);
    expect(failure).toMatchObject({ code: 'antigravity_sign_in_suspended', message: expect.stringContaining(`Google says: "${google}"`) });
    expect((failure as Error).message).not.toMatch(/secret-token|person@example/);
    mockSpawn.mockClear();
    await expect(runAntigravityCli({ runtime: account, model: 'default', prompt: 'x', signal: new AbortController().signal, onEvent: () => {} }))
      .rejects.toMatchObject({ code: 'antigravity_sign_in_suspended' });
    await expect(readAntigravityCliCommand(account, 'models')).rejects.toMatchObject({ code: 'antigravity_sign_in_suspended' });
    expect(mockSpawn).not.toHaveBeenCalled();
  });

  test('a suspension seen by an API-key run is reported but stops nothing', async () => {
    suspendedRun('ERROR', 1);
    await expect(runAntigravityCli({ runtime, model: 'default', prompt: 'x', signal: new AbortController().signal, onEvent: () => {} }))
      .rejects.toMatchObject({ code: 'antigravity_sign_in_suspended' });
    child = new FakeChild();
    child.stdin.on('finish', () => {
      child.stdout.write('{"event":"result","result":{"conversation_id":"id","status":"SUCCESS","response":"done"}}\n');
      setImmediate(() => child.emit('close', 0));
    });
    await expect(runAntigravityCli({ runtime: account, model: 'default', prompt: 'x', signal: new AbortController().signal, onEvent: () => {} })).resolves.toBeUndefined();
  });

  test('with several people on FLUJO, someone the sign-in does not belong to is refused before the CLI starts', async () => {
    const created = Date.now() - 1000;
    const admin = (id: string, name: string, createdAt: number) => ({ id, name, displayName: name, passwordHash: passwordHash(),
      role: 'admin' as const, hostAccess: true, disabled: false, generation: 1, createdAt });
    await mutateAccounts(() => ({ schemaVersion: 1, enabled: true, revision: 0, teams: [], apiTokens: [], workspaces: {},
      users: [admin('u_owner0000000000000', 'owner', created), admin('u_second000000000000', 'second', created + 1)] }));
    const asSecond = <T>(task: () => Promise<T>) => runWithAccountPrincipal({ kind: 'session', userId: 'u_second000000000000', sessionId: 's_second', generation: 1 }, task);
    await expect(asSecond(() => runAntigravityCli({ runtime: account, model: 'default', prompt: 'x', signal: new AbortController().signal, onEvent: () => {} })))
      .rejects.toMatchObject({ code: 'antigravity_sign_in_one_person' });
    await expect(asSecond(() => readAntigravityCliCommand(account, 'models'))).rejects.toMatchObject({ code: 'antigravity_sign_in_one_person' });
    expect(mockSpawn).not.toHaveBeenCalled();
    child.stdin.on('finish', () => { child.stdout.write('1.5.13\n'); setImmediate(() => child.emit('close', 0)); });
    await expect(asSecond(() => readAntigravityCliCommand(runtime, 'version'))).resolves.toContain('1.5.13');
  });
});

// Refusals printed by the official CLI 1.4.8 before it starts a conversation.
test.each([
  ['invalid model selection (--model "gemini-3.1-pro" --effort "medium"): gemini-3.1-pro has no "medium" effort (available: low, high)',
    'This Antigravity model has no "medium" effort level. It offers low, high. Choose one of them in the model settings.'],
  ['invalid model selection (--model "gemini-3.1-pro-high" --effort "low"): --model gemini-3.1-pro-high conflicts with --effort=low',
    'This Antigravity model name already includes an effort level. Choose the name without the level to pick an effort, or clear the effort setting.'],
  ['invalid model selection (--model "no-such-model" --effort "high"): --effort is not supported for model "no-such-model"',
    'This Antigravity model has no effort levels. Clear the effort setting in the model settings.'],
  ['invalid model selection (--model "no-such-model" --effort ""): model no-such-model is not recognized as a known model or custom model in settings',
    'The Antigravity CLI does not know this model. Reload the model list and choose a listed model.'],
  ['invalid model selection (--model "x" --effort "high"): something new account@example.com',
    'The Antigravity CLI refused this model selection. Reload the model list and check the model and effort settings.'],
])('the CLI refusal %j is explained in FLUJO words, also when reopening a conversation', async (diagnostic, expected) => {
  for (const resumeConversationId of [undefined, 'saved-1']) {
    child = new FakeChild();
    mockSpawn.mockReset().mockImplementation(() => {
      setImmediate(() => {
        child.emit('spawn');
        child.stdout.write(JSON.stringify({ event: 'result', result: { conversation_id: '', status: 'ERROR', response: '', error: diagnostic, num_turns: 0 } }) + '\n');
        setImmediate(() => child.emit('close', 1));
      });
      return child;
    });
    let sent = '';
    child.stdin.on('data', chunk => { sent += String(chunk); });
    const onEvent = jest.fn();
    const failure = await runAntigravityCli({ runtime, model: 'gemini-3.1-pro', prompt: 'x', signal: new AbortController().signal, onEvent,
      ...(resumeConversationId ? { resumeConversationId } : {}) }).catch((error: Error) => error);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe(expected);
    expect((failure as Error).name).not.toBe('AntigravityResumeMiss');
    expect(onEvent).not.toHaveBeenCalled();
    if (resumeConversationId) expect(sent).toBe('');
  }
});
