import { DISCOVERY_PATIENCE_MS, discoverWorkspaces, fallbackWorkspace, pauseAfterFailure } from '@/frontend/utils/workspaceDiscovery';

const ok = (names: string[]) => ({ ok: true, status: 200, json: async () => ({ workspaces: names.map((name) => ({ name })) }) });
const failing = (status = 500) => ({ ok: false, status, json: async () => ({}) });
const preparing = (retryAfter: string | null) => ({
  ok: false,
  status: 503,
  headers: { get: () => retryAfter },
  json: async () => ({ code: 'WORKSPACE_LAYOUT_PREPARING' }),
});

function clock() {
  let time = 0;
  const waits: number[] = [];
  return {
    now: () => time,
    wait: async (ms: number) => { waits.push(ms); time += ms; },
    waits,
  };
}

describe('discoverWorkspaces (#1427)', () => {
  it('waits through a slow start instead of giving up after a few quick failures', async () => {
    const { now, wait, waits } = clock();
    const onSlow = jest.fn();
    const request = jest.fn()
      .mockRejectedValueOnce(new Error('aborted'))
      .mockResolvedValueOnce(failing(500))
      .mockResolvedValueOnce(failing(502))
      .mockRejectedValueOnce(new Error('ECONNRESET'))
      .mockResolvedValueOnce(failing(500))
      .mockResolvedValueOnce(ok(['default-workspace', 'team-b']));
    const outcome = await discoverWorkspaces({ request, wait, now, onSlow });
    expect(outcome).toEqual({ kind: 'ready', names: new Set(['default-workspace', 'team-b']) });
    expect(request).toHaveBeenCalledTimes(6);
    expect(waits).toEqual([250, 500, 1000, 2000, 4000]);
    expect(onSlow).toHaveBeenCalledTimes(5);
  });

  it.each([['ONLY_ITS_COMPUTER', true], ['ADDRESS_NOT_OPEN', false]])('takes the refusal %s for an answer, not for silence', async (code, itsComputer) => {
    const { now, wait, waits } = clock();
    const request = jest.fn().mockResolvedValue({ ok: false, status: 403, json: async () => ({ code }) });
    expect(await discoverWorkspaces({ request, wait, now })).toEqual({ kind: 'not-open-here', itsComputer });
    expect(waits).toEqual([]);
  });

  it('says at once that FLUJO may not write in its folder, and opens as soon as it may', async () => {
    const { now, wait } = clock();
    const refused = { folder: '/app/data', command: 'chown' };
    const onRefusedFolder = jest.fn();
    const request = jest.fn();
    for (let asked = 0; asked < 100; asked += 1) request.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({ code: 'WORKSPACE_LAYOUT_UNAVAILABLE', refusedFolder: refused }) });
    request.mockResolvedValueOnce(ok(['default-workspace']));
    expect((await discoverWorkspaces({ request, wait, now, onRefusedFolder })).kind).toBe('ready');
    expect(onRefusedFolder).toHaveBeenNthCalledWith(1, refused);
  });

  it('gives up only after the patience window, with pauses capped at five seconds', async () => {
    const { now, wait, waits } = clock();
    const request = jest.fn().mockResolvedValue(failing(500));
    expect(await discoverWorkspaces({ request, wait, now })).toEqual({ kind: 'unavailable' });
    expect(waits.reduce((sum, ms) => sum + ms, 0)).toBeGreaterThanOrEqual(DISCOVERY_PATIENCE_MS);
    expect(Math.max(...waits)).toBe(5000);
    expect(request.mock.calls.length).toBeLessThan(20);
  });

  it('keeps polling while the server migrates, and a migration resets the patience window', async () => {
    const { now, wait, waits } = clock();
    const onMigrating = jest.fn();
    const request = jest.fn()
      .mockResolvedValueOnce(failing(500))
      .mockResolvedValueOnce(preparing('0'))
      .mockResolvedValueOnce(preparing(null))
      .mockResolvedValueOnce(failing(500))
      .mockResolvedValueOnce(ok(['default-workspace']));
    // 2750 ms pass before the second failure; without the reset a 300 ms window would already be over.
    expect((await discoverWorkspaces({ request, wait, now, onMigrating, patienceMs: 300 })).kind).toBe('ready');
    expect(onMigrating).toHaveBeenCalledTimes(2);
    expect(waits).toEqual([250, 500, 2000, 250]);
  });

  it('stops at once for owner sign-in and when cancelled', async () => {
    const request = jest.fn().mockResolvedValue({ ok: false, status: 401, json: async () => ({}) });
    expect(await discoverWorkspaces({ request })).toEqual({ kind: 'owner-auth' });
    expect(request).toHaveBeenCalledTimes(1);

    let cancelled = false;
    const slow = jest.fn().mockResolvedValue(failing(500));
    const outcome = await discoverWorkspaces({
      request: slow,
      wait: async () => { cancelled = true; },
      isCancelled: () => cancelled,
    });
    expect(outcome).toEqual({ kind: 'cancelled' });
    expect(slow).toHaveBeenCalledTimes(1);
  });

  it('drops invalid workspace names from the answer', async () => {
    const request = jest.fn().mockResolvedValue(ok(['default-workspace', '../etc', 'CON']));
    expect(await discoverWorkspaces({ request })).toEqual({ kind: 'ready', names: new Set(['default-workspace']) });
  });

  it('grows the pause after each failure up to five seconds', () => {
    expect([1, 2, 3, 4, 5, 6, 12].map(pauseAfterFailure)).toEqual([250, 500, 1000, 2000, 4000, 5000, 5000]);
  });

  it('tells a signed-out person in multi-user mode apart from owner sign-in (#574)', async () => {
    const request = jest.fn().mockResolvedValue({
      ok: false, status: 401, json: async () => ({ error: 'Sign in to continue.', code: 'ACCOUNT_SIGN_IN_REQUIRED' }),
    });
    expect(await discoverWorkspaces({ request })).toEqual({ kind: 'account-sign-in' });
    expect(request).toHaveBeenCalledTimes(1);

    const unreadable = jest.fn().mockResolvedValue({ ok: false, status: 401, json: async () => { throw new SyntaxError('not json'); } });
    expect(await discoverWorkspaces({ request: unreadable })).toEqual({ kind: 'owner-auth' });
  });

  it('stops when the accounts file is damaged (#574)', async () => {
    const request = jest.fn().mockResolvedValue({
      ok: false, status: 503, headers: { get: () => '30' },
      json: async () => ({ error: 'Sign-in is unavailable because the accounts file is damaged.', code: 'ACCOUNTS_DAMAGED' }),
    });
    expect(await discoverWorkspaces({ request })).toEqual({ kind: 'accounts-damaged' });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['SIGN_IN_NOT_SET_UP', 'no-sign-in'],
    ['OWNER_AUTH_UNAVAILABLE', 'owner-file-unusable'],
  ])('stops at once when nobody can sign in (%s)', async (code, kind) => {
    const request = jest.fn().mockResolvedValue({ ok: false, status: 503, json: async () => ({ code }) });
    expect(await discoverWorkspaces({ request })).toEqual({ kind });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('keeps trying when a successful answer is not readable instead of reporting no workspaces', async () => {
    const { now, wait } = clock();
    const request = jest.fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => { throw new SyntaxError('half a body'); } })
      .mockResolvedValueOnce(ok(['default-workspace']));
    expect(await discoverWorkspaces({ request, wait, now })).toEqual({ kind: 'ready', names: new Set(['default-workspace']) });
    expect(request).toHaveBeenCalledTimes(2);
  });
});

describe('fallbackWorkspace (#574)', () => {
  it('prefers the default workspace, as in single-user mode', () => {
    expect(fallbackWorkspace(new Set(['team-b', 'default-workspace']))).toBe('default-workspace');
  });

  it('uses the first listed workspace when this person does not have the default one', () => {
    expect(fallbackWorkspace(new Set(['ada-private', 'team-b']))).toBe('ada-private');
  });

  it('has nothing to offer a person without workspaces', () => {
    expect(fallbackWorkspace(new Set())).toBeNull();
  });
});
