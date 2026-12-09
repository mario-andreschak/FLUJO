/**
 * Guardrails for Antigravity models without an API key, which run on the
 * Google sign-in of the computer's Antigravity CLI (#1478): one person only,
 * at most four runs at once with the rest waiting in order, and a stop after
 * Google suspends the sign-in that only the person's own Test model lifts.
 */
import { runWithAccountPrincipal } from '@/backend/services/accounts/context';
import { computerSignInHolder } from '@/backend/services/accounts/access';
import { mutateAccounts } from '@/backend/services/accounts/store';
import { startCodexToolBridge } from '@/backend/services/model/adapters/codexToolBridge';
import {
  ANTIGRAVITY_SIGN_IN_PARALLEL_RUNS, AntigravitySignInError, antigravitySignInRunCount, antigravitySignInSkip,
  antigravitySignInKey, antigravitySignInWorked, antigravitySuspension, assertAntigravitySignInHolder, assertAntigravitySignInUse,
  googleSuspensionNotice, isAntigravityRecheck,
  outsideAntigravityRun, runAntigravityRecheck, withAntigravitySignInRun, _resetAntigravitySignInForTests,
} from '@/backend/services/model/adapters/antigravitySignIn';
import { antigravityAccountProfile } from '@/backend/services/model/adapters/antigravityAcpProfile';
import { runWithWorkspace } from '@/utils/workspace';
import type { AccountsFile, AccountUser } from '@/shared/types/accounts';
import { passwordHash } from '../accounts/fixtures';
import { useTemporaryDataDir } from '../accounts/helpers';

const now = Date.now();
const ids = { owner: 'u_owner0000000000000', second: 'u_second000000000000', trusted: 'u_trusted00000000000', team: 't_team00000000000000' };
const person = (id: string, name: string, createdAt: number, extra: Partial<AccountUser> = {}): AccountUser => ({
  id, name, displayName: name, passwordHash: passwordHash(), role: 'admin', hostAccess: true, disabled: false,
  generation: 1, createdAt, ...extra,
});
/** The first person (who turned sign-in on) is listed last, so file order cannot decide. */
function accounts(change: { ownerDisabled?: boolean } = {}): AccountsFile {
  return {
    schemaVersion: 1, enabled: true, revision: 0, apiTokens: [
      { id: 'tok-owner', userId: ids.owner, digest: 'a'.repeat(64), scopes: ['openai:execute'], issuedAt: now - 10, expiresAt: now + 100_000, revokedAt: null },
    ],
    users: [
      person(ids.second, 'second', now - 500),
      person(ids.trusted, 'trusted', now - 400, { role: 'member' }),
      person(ids.owner, 'owner', now - 1000, { disabled: change.ownerDisabled === true }),
    ],
    teams: [{ id: ids.team, name: 'Team', generation: 1, createdAt: now - 300, members: [
      { userId: ids.owner, role: 'owner', state: 'member' }, { userId: ids.second, role: 'member', state: 'member' },
    ] }],
    workspaces: {
      'owner-ws': { ownerType: 'user', ownerId: ids.owner, assignedAt: now },
      'second-ws': { ownerType: 'user', ownerId: ids.second, assignedAt: now },
      'team-ws': { ownerType: 'team', ownerId: ids.team, assignedAt: now },
    },
  };
}
const session = (userId: string) => ({ kind: 'session' as const, userId, sessionId: `s_${userId}`, generation: 1 });
const token = { kind: 'api-token' as const, userId: ids.owner, tokenId: 'tok-owner', scopes: ['openai:execute' as const] };
const refusal = (task: () => Promise<unknown>) => task().then(() => undefined, (error: unknown) => error);

const GOOGLE = 'This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.';
/** What the CLI logs, from google-antigravity/antigravity-cli#1597, with made-up private details around it. */
const CLI_REPORT = `E1117 06:06:42.072087 6668 errorreport.go:307] agent executor error: generating and executing: PERMISSION_DENIED (code 403): ${GOOGLE} Private detail for person\n`
  + 'Error ID: cec98619-29a9-4ba2-b837-06d27ad6c678-8 account person@example.com token ya29.secret-token';

beforeEach(() => _resetAntigravitySignInForTests());

describe('who may use the computer\'s Google sign-in', () => {
  let restore: () => Promise<void>;
  beforeEach(async () => ({ restore } = await useTemporaryDataDir()));
  afterEach(async () => restore());

  it('is everyone\'s while one person uses FLUJO', async () => {
    await expect(assertAntigravitySignInUse()).resolves.toBeUndefined();
    await expect(runWithAccountPrincipal(session(ids.second), () => assertAntigravitySignInUse())).resolves.toBeUndefined();
  });

  it('belongs to the first person, the admin who turned on sign-in for several people', async () => {
    await mutateAccounts(() => accounts());
    expect(computerSignInHolder(accounts())?.id).toBe(ids.owner);
    await expect(runWithAccountPrincipal(session(ids.owner), () => assertAntigravitySignInUse())).resolves.toBeUndefined();
    await expect(runWithAccountPrincipal(token, () => assertAntigravitySignInUse())).resolves.toBeUndefined();
    for (const other of [ids.second, ids.trusted]) {
      const error = await refusal(() => runWithAccountPrincipal(session(other), () => assertAntigravitySignInUse()));
      expect(error).toBeInstanceOf(AntigravitySignInError);
      expect(error).toMatchObject({ code: 'antigravity_sign_in_one_person', status: 403,
        message: expect.stringMatching(/only the first admin[\s\S]*add a model with your own Gemini API key \(for example a copy of this one\)/) });
    }
  });

  it('serves automatic work only in the first person\'s own workspace, never a team\'s', async () => {
    await mutateAccounts(() => accounts());
    await expect(runWithWorkspace('owner-ws', () => assertAntigravitySignInUse())).resolves.toBeUndefined();
    for (const workspace of ['second-ws', 'team-ws', 'unassigned-ws']) {
      await expect(runWithWorkspace(workspace, () => assertAntigravitySignInUse()))
        .rejects.toMatchObject({ code: 'antigravity_sign_in_one_person' });
    }
  });

  it('goes to nobody while the first person is turned off, never to the next admin', async () => {
    await mutateAccounts(() => accounts({ ownerDisabled: true }));
    expect(computerSignInHolder(accounts({ ownerDisabled: true }))).toBeUndefined();
    await expect(runWithAccountPrincipal(session(ids.second), () => assertAntigravitySignInUse()))
      .rejects.toMatchObject({ code: 'antigravity_sign_in_one_person' });
    await expect(runWithWorkspace('owner-ws', () => assertAntigravitySignInUse()))
      .rejects.toMatchObject({ code: 'antigravity_sign_in_one_person' });
    expect(await runWithAccountPrincipal(session(ids.second), () => antigravitySignInSkip('flujo'))).toBe('needs_api_key');
  });

  it('serves the one owner of a worker', async () => {
    await mutateAccounts(() => accounts());
    const previous = process.env.FLUJO_WORKER_MODE;
    process.env.FLUJO_WORKER_MODE = '1';
    try {
      await expect(runWithAccountPrincipal(session(ids.second), () => assertAntigravitySignInUse())).resolves.toBeUndefined();
    } finally {
      if (previous === undefined) delete process.env.FLUJO_WORKER_MODE; else process.env.FLUJO_WORKER_MODE = previous;
    }
  });
});

describe('runs at once on one Google sign-in', () => {
  /** A run that holds its place until `finish`; started inside another run, it is that run's tool call. */
  const held = () => {
    const progress = { started: false };
    let finish!: () => void;
    const done = new Promise<void>(resolve => { finish = resolve; });
    let started!: () => void;
    const running = new Promise<void>(resolve => { started = resolve; });
    const run = withAntigravitySignInRun({}, async () => { progress.started = true; started(); await done; });
    return { run, running, finish, progress };
  };
  const LIMIT = ANTIGRAVITY_SIGN_IN_PARALLEL_RUNS;
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const queued = async (count: number) => { while (antigravitySignInRunCount().waiting < count) await settle(); };

  it('runs four, lets later ones wait in order, and starts the next as soon as one ends', async () => {
    const first = Array.from({ length: ANTIGRAVITY_SIGN_IN_PARALLEL_RUNS }, held);
    await Promise.all(first.map(item => item.running));
    const order: string[] = [];
    const waiting = jest.fn();
    const fifth = withAntigravitySignInRun({ onWaiting: () => waiting('fifth'), onStarted: () => order.push('fifth started') },
      async () => { order.push('fifth ran'); });
    const sixth = withAntigravitySignInRun({ onWaiting: () => waiting('sixth') }, async () => { order.push('sixth ran'); });
    await queued(2);
    expect(antigravitySignInRunCount()).toEqual({ running: 4, waiting: 2 });
    expect(waiting.mock.calls).toEqual([['fifth'], ['sixth']]);
    expect(order).toEqual([]);
    first[0].finish();
    await fifth;
    expect(order).toEqual(['fifth started', 'fifth ran']);
    await sixth;
    expect(order).toEqual(['fifth started', 'fifth ran', 'sixth ran']);
    for (const item of first.slice(1)) item.finish();
    await Promise.all(first.map(item => item.run));
    expect(antigravitySignInRunCount()).toEqual({ running: 0, waiting: 0 });
  });

  it('frees a place when a run fails and when a waiting run is stopped', async () => {
    await expect(withAntigravitySignInRun({}, async () => { throw new Error('CLI crashed'); })).rejects.toThrow('CLI crashed');
    expect(antigravitySignInRunCount()).toEqual({ running: 0, waiting: 0 });
    const busy = Array.from({ length: ANTIGRAVITY_SIGN_IN_PARALLEL_RUNS }, held);
    await Promise.all(busy.map(item => item.running));
    const stop = new AbortController();
    const task = jest.fn();
    const stopped = withAntigravitySignInRun({ signal: stop.signal }, task);
    await queued(1);
    expect(antigravitySignInRunCount()).toEqual({ running: 4, waiting: 1 });
    stop.abort();
    await expect(stopped).rejects.toMatchObject({ name: 'AbortError' });
    expect(task).not.toHaveBeenCalled();
    expect(antigravitySignInRunCount()).toEqual({ running: 4, waiting: 0 });
    for (const item of busy) item.finish();
    await Promise.all(busy.map(item => item.run));
    expect(antigravitySignInRunCount()).toEqual({ running: 0, waiting: 0 });
  });

  it('lets a run started from a running run\'s tool call use its parent\'s place, never a fifth one', async () => {
    const others = Array.from({ length: LIMIT - 1 }, held);
    await Promise.all(others.map(item => item.running));
    const waiting = jest.fn();
    const parent = withAntigravitySignInRun({}, () =>
      withAntigravitySignInRun({ onWaiting: waiting }, async () => antigravitySignInRunCount()));
    expect(await parent).toEqual({ running: LIMIT, waiting: 0 });
    expect(waiting).not.toHaveBeenCalled();
    for (const item of others) item.finish();
    await Promise.all(others.map(item => item.run));
    expect(antigravitySignInRunCount()).toEqual({ running: 0, waiting: 0 });
  });

  it('shares the parent\'s place among runs its parallel tool calls start, and serves them before runs that started on their own', async () => {
    const others = Array.from({ length: LIMIT - 1 }, held);
    await Promise.all(others.map(item => item.running));
    let children: Array<ReturnType<typeof held>> = [];
    let parentStarted!: () => void;
    const parentRunning = new Promise<void>(resolve => { parentStarted = resolve; });
    let startChildren!: () => void;
    const go = new Promise<void>(resolve => { startChildren = resolve; });
    const parent = withAntigravitySignInRun({}, async () => {
      parentStarted();
      await go;
      children = Array.from({ length: 3 }, held);
      await Promise.all(children.map(child => child.run));
    });
    await parentRunning;
    const late = held();
    await queued(1);
    startChildren();
    while (!children.length) await settle();
    await children[0].running;
    await queued(3);
    expect(antigravitySignInRunCount()).toEqual({ running: LIMIT, waiting: 3 });
    expect(children.map(child => child.progress.started)).toEqual([true, false, false]);

    others[0].finish();
    await children[1].running;
    expect(late.progress.started).toBe(false);
    expect(antigravitySignInRunCount()).toEqual({ running: LIMIT, waiting: 2 });

    children[0].finish();
    await children[2].running;
    expect(late.progress.started).toBe(false);
    expect(antigravitySignInRunCount()).toEqual({ running: LIMIT, waiting: 1 });

    children[1].finish();
    await late.running;
    expect(antigravitySignInRunCount()).toEqual({ running: LIMIT, waiting: 0 });

    children[2].finish();
    await parent;
    expect(antigravitySignInRunCount()).toEqual({ running: LIMIT - 1, waiting: 0 });
    for (const item of [late, ...others]) item.finish();
    await Promise.all([late, ...others].map(item => item.run));
    expect(antigravitySignInRunCount()).toEqual({ running: 0, waiting: 0 });
  });

  it('makes work a run leaves behind, such as a detached sub-flow, wait for a place of its own', async () => {
    const others = Array.from({ length: LIMIT - 1 }, held);
    await Promise.all(others.map(item => item.running));
    const waiting = jest.fn();
    let detached: Promise<string> | undefined;
    await withAntigravitySignInRun({}, async () => {
      detached = outsideAntigravityRun(() => withAntigravitySignInRun({ onWaiting: waiting }, async () => 'detached ran'));
      await queued(1);
      expect(antigravitySignInRunCount()).toEqual({ running: LIMIT, waiting: 1 });
    });
    await expect(detached).resolves.toBe('detached ran');
    expect(waiting).toHaveBeenCalledTimes(1);
    for (const item of others) item.finish();
    await Promise.all(others.map(item => item.run));
    expect(antigravitySignInRunCount()).toEqual({ running: 0, waiting: 0 });
  });

  it('keeps a lent place taken until the run using it ends, and treats later work of an ended run as its own', async () => {
    let child: ReturnType<typeof held> | undefined;
    let parentEnded!: () => void;
    const ended = new Promise<void>(resolve => { parentEnded = resolve; });
    let afterParent: Promise<string> | undefined;
    const waiting = jest.fn();
    await withAntigravitySignInRun({}, async () => {
      child = held();
      afterParent = ended.then(() => withAntigravitySignInRun({ onWaiting: waiting }, async () => 'after'));
      await child.running;
    });
    expect(antigravitySignInRunCount()).toEqual({ running: 1, waiting: 0 });
    const others = Array.from({ length: LIMIT - 1 }, held);
    await Promise.all(others.map(item => item.running));
    parentEnded();
    await queued(1);
    expect(waiting).toHaveBeenCalledTimes(1);
    child!.finish();
    await expect(afterParent).resolves.toBe('after');
    expect(antigravitySignInRunCount()).toEqual({ running: LIMIT - 1, waiting: 0 });
    for (const item of others) item.finish();
    await Promise.all(others.map(item => item.run));
    expect(antigravitySignInRunCount()).toEqual({ running: 0, waiting: 0 });
  });

  it('carries the parent\'s place through the tool bridge to a run its tool call starts', async () => {
    const call = (url: string) => fetch(url, { method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'nested_turn', arguments: {} } }) })
      .then(response => response.json() as Promise<{ result: { content: Array<{ text: string }> } }>);
    const nestedTool = (waited: jest.Mock) => [{ name: 'nested_turn', description: '', inputSchema: {},
      handler: async () => ({ content: [{ type: 'text' as const, text: await withAntigravitySignInRun({ onWaiting: waited }, async () => 'nested ran') }] }) }];

    const others = Array.from({ length: ANTIGRAVITY_SIGN_IN_PARALLEL_RUNS - 1 }, held);
    await Promise.all(others.map(item => item.running));
    const insideWaited = jest.fn();
    let published!: (url: string) => void;
    const url = new Promise<string>(resolve => { published = resolve; });
    let finishParent!: () => void;
    const parentDone = new Promise<void>(resolve => { finishParent = resolve; });
    const parent = withAntigravitySignInRun({}, async () => {
      const bridge = await startCodexToolBridge(nestedTool(insideWaited));
      published(bridge.url);
      try { await parentDone; } finally { await bridge.close(); }
    });
    // The CLI calls the bridge from its own process; here the call comes from outside the run too.
    const answer = await call(await url);
    finishParent();
    await parent;
    expect(answer.result.content[0].text).toBe('nested ran');
    expect(insideWaited).not.toHaveBeenCalled();

    // Control: the same tool on a bridge that no run started waits for a free place.
    others.push(held());
    await others[others.length - 1].running;
    const outsideWaited = jest.fn();
    const bridge = await startCodexToolBridge(nestedTool(outsideWaited));
    try {
      const outside = call(bridge.url);
      while (!outsideWaited.mock.calls.length) await settle();
      others[0].finish();
      expect((await outside).result.content[0].text).toBe('nested ran');
    } finally { await bridge.close(); }
    for (const item of others.slice(1)) item.finish();
    await Promise.all(others.map(item => item.run));
    expect(antigravitySignInRunCount()).toEqual({ running: 0, waiting: 0 });
  });
});

describe('Google suspends the sign-in', () => {
  let restore: () => Promise<void>;
  beforeEach(async () => ({ restore } = await useTemporaryDataDir()));
  afterEach(async () => restore());

  it('shows Google\'s own words and the appeal form, and nothing else of the CLI\'s output', () => {
    expect(googleSuspensionNotice(CLI_REPORT)).toEqual({ words: GOOGLE, appeal: 'https://forms.gle/hGzM9MEUv2azZsrb9' });
    const body = JSON.stringify({ error: { code: 403, message: GOOGLE, status: 'PERMISSION_DENIED', details: [{ reason: 'TOS_VIOLATION',
      metadata: { appeal_url: 'https://forms.gle/AbCdEf123456', appeal_url_link_text: 'Submit Appeal' } }] } });
    expect(googleSuspensionNotice(body)).toEqual({ words: GOOGLE, appeal: 'https://forms.gle/AbCdEf123456' });
    // The form the CLI prints over ACP ends Google's sentence with a comma before `Status:`.
    expect(googleSuspensionNotice('Error 403, Message: This service has been disabled in this account for violation of Terms of Service, '
      + 'Status: PERMISSION_DENIED, Details: [reason:TOS_VIOLATION]')).toEqual({
      words: 'This service has been disabled in this account for violation of Terms of Service.', appeal: 'https://forms.gle/hGzM9MEUv2azZsrb9' });
    expect(googleSuspensionNotice('PERMISSION_DENIED reason TOS_VIOLATION')).toEqual({ words: 'TOS_VIOLATION', appeal: expect.any(String) });
    expect(googleSuspensionNotice('403 PERMISSION_DENIED: caller does not have permission')).toBeUndefined();
    const message = antigravitySuspension(CLI_REPORT, true)!.message;
    expect(message).toContain(`Google says: "${GOOGLE}"`);
    expect(message).toMatch(/schedules, triggers and other automatic flows[\s\S]*appeal once[\s\S]*second violation is permanent[\s\S]*"Test model"/);
    expect(message).not.toMatch(/person@example|secret-token|cec98619|Private detail/);
  });

  it('stops every later account run before the CLI starts, also in fallback policies', async () => {
    const reported = antigravitySuspension(CLI_REPORT, true);
    expect(reported).toMatchObject({ code: 'antigravity_sign_in_suspended', status: 403 });
    await expect(assertAntigravitySignInUse()).rejects.toMatchObject({ code: 'antigravity_sign_in_suspended', message: reported!.message });
    expect(await antigravitySignInSkip('flujo')).toBe('suspended');
    expect(await antigravitySignInSkip('outside-app')).toBe('needs_api_key');
  });

  it('reports a refused API-key run without stopping the sign-in', async () => {
    expect(antigravitySuspension(CLI_REPORT, false)).toMatchObject({ code: 'antigravity_sign_in_suspended',
      message: expect.stringContaining(`Google says: "${GOOGLE}"`) });
    await expect(assertAntigravitySignInUse()).resolves.toBeUndefined();
  });

  it('lets the person\'s own Test model run, and only a test that works lifts the stop', async () => {
    antigravitySuspension(CLI_REPORT, true);
    antigravitySignInWorked();
    await expect(assertAntigravitySignInUse()).rejects.toMatchObject({ code: 'antigravity_sign_in_suspended' });
    await runAntigravityRecheck(async () => {
      await expect(assertAntigravitySignInUse()).resolves.toBeUndefined();
      expect(await antigravitySignInSkip('flujo')).toBeUndefined();
    });
    await expect(assertAntigravitySignInUse()).rejects.toMatchObject({ code: 'antigravity_sign_in_suspended' });
    await runAntigravityRecheck(async () => antigravitySignInWorked());
    await expect(assertAntigravitySignInUse()).resolves.toBeUndefined();
  });

  it('holds for every copy of this code in one FLUJO, and is forgotten when FLUJO restarts', async () => {
    antigravitySuspension(CLI_REPORT, true);
    await jest.isolateModulesAsync(async () => {
      const copy = await import('@/backend/services/model/adapters/antigravitySignIn');
      await expect(copy.assertAntigravitySignInUse()).rejects.toMatchObject({ code: 'antigravity_sign_in_suspended' });
    });
    const flujoProcess = globalThis as typeof globalThis & { __flujoAntigravitySignIn?: unknown };
    const kept = flujoProcess.__flujoAntigravitySignIn;
    delete flujoProcess.__flujoAntigravitySignIn;
    try {
      await jest.isolateModulesAsync(async () => {
        const restarted = await import('@/backend/services/model/adapters/antigravitySignIn');
        await expect(restarted.assertAntigravitySignInUse()).resolves.toBeUndefined();
      });
    } finally {
      flujoProcess.__flujoAntigravitySignIn = kept;
    }
  });
});

describe('the sign-in these rules count by', () => {
  it('is FLUJO\'s own account profile of the Antigravity CLI, not a home folder or a setting', () => {
    expect(antigravitySignInKey()).toBe(antigravityAccountProfile().root);
  });

  it('lets the person sign in or out while runs are stopped, and tells the pool when the Test model runs', async () => {
    antigravitySuspension(CLI_REPORT, true);
    await expect(assertAntigravitySignInUse()).rejects.toMatchObject({ code: 'antigravity_sign_in_suspended' });
    await expect(assertAntigravitySignInHolder()).resolves.toBeUndefined();
    expect(isAntigravityRecheck()).toBe(false);
    await expect(runAntigravityRecheck(async () => isAntigravityRecheck())).resolves.toBe(true);
  });
});
