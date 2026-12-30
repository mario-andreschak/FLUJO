/**
 * #1740: FLUJO looks for the AI subscriptions a new user already has on this
 * computer. Every probe is a stand-in here: no real CLI, login or home folder
 * is touched.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectSubscriptions, isClaudeCodeUsed, type SubscriptionProbes } from '@/backend/services/model/subscriptionDetection';

const everythingThere = (): SubscriptionProbes => ({
  hosted: () => false,
  mayStartPrograms: async () => true,
  mayUseComputerSignIn: async () => true,
  codexRuntime: async () => 'available',
  codexLogin: async () => ({ authentication: 'login-detected' }),
  claudeRuntime: async () => 'available',
  claudeCodeUsed: async () => true,
  claudeLogin: async () => false,
  antigravityInstalled: () => true,
});

const byProvider = async (probes: SubscriptionProbes) =>
  Object.fromEntries((await detectSubscriptions(probes)).map(subscription => [subscription.provider, subscription]));

describe('detectSubscriptions', () => {
  it('reports Codex ready, Claude waiting for a token and Antigravity waiting for its sign-in check', async () => {
    expect(await detectSubscriptions(everythingThere())).toEqual([
      { provider: 'codex', found: true, ready: true },
      { provider: 'claude-subscription', found: true, ready: false, next: 'paste-token' },
      { provider: 'antigravity-cli', found: true, ready: false, next: 'check-sign-in' },
    ]);
  });

  it('calls Claude ready when Claude Code reports a subscription login a model without a token runs on', async () => {
    expect((await byProvider({ ...everythingThere(), claudeLogin: async () => true }))['claude-subscription'])
      .toEqual({ provider: 'claude-subscription', found: true, ready: true });
  });

  it('asks Claude Code only where Claude is used and this person may use the computer\'s sign-in', async () => {
    const claudeLogin = jest.fn(async () => true);
    expect((await byProvider({ ...everythingThere(), claudeLogin, mayUseComputerSignIn: async () => false }))['claude-subscription'])
      .toEqual({ provider: 'claude-subscription', found: true, ready: false, next: 'paste-token' });
    expect((await byProvider({ ...everythingThere(), claudeLogin, claudeCodeUsed: async () => false }))['claude-subscription'])
      .toEqual({ provider: 'claude-subscription', found: false, ready: false });
    expect((await byProvider({ ...everythingThere(), claudeLogin, claudeRuntime: async () => 'missing' }))['claude-subscription'])
      .toEqual({ provider: 'claude-subscription', found: true, ready: false, next: 'repair' });
    expect(claudeLogin).not.toHaveBeenCalled();
  });

  it('finds nothing on a computer without any of the three', async () => {
    const result = await detectSubscriptions({
      ...everythingThere(),
      codexLogin: async () => ({ authentication: 'needs-connection' }),
      claudeCodeUsed: async () => false,
      antigravityInstalled: () => false,
    });
    expect(result.every(subscription => !subscription.found && !subscription.ready)).toBe(true);
    expect(result.map(subscription => subscription.provider)).toEqual(['codex', 'claude-subscription', 'antigravity-cli']);
  });

  it('never calls a Codex login usable when it is incompatible or the runtime is missing', async () => {
    expect((await byProvider({ ...everythingThere(), codexLogin: async () => ({ authentication: 'incompatible' }) })).codex)
      .toEqual({ provider: 'codex', found: true, ready: false, next: 'repair' });
    expect((await byProvider({ ...everythingThere(), codexRuntime: async () => 'missing' })).codex)
      .toEqual({ provider: 'codex', found: true, ready: false, next: 'repair' });
    expect((await byProvider({ ...everythingThere(), codexLogin: async () => ({ authentication: 'unknown' }) })).codex)
      .toEqual({ provider: 'codex', found: false, ready: false });
  });

  it('keeps the computer\'s sign-ins from a person who may not use them', async () => {
    const result = await byProvider({ ...everythingThere(), mayUseComputerSignIn: async () => false });
    expect(result.codex).toEqual({ provider: 'codex', found: true, ready: false, next: 'not-allowed' });
    expect(result['antigravity-cli']).toMatchObject({ ready: false, next: 'not-allowed' });
    const noPrograms = await byProvider({ ...everythingThere(), mayStartPrograms: async () => false });
    expect(Object.values(noPrograms).every(subscription => !subscription.ready && subscription.next === 'not-allowed')).toBe(true);
  });

  it('finds nothing on a hosted FLUJO, which never runs these programs', async () => {
    const probes = { ...everythingThere(), hosted: () => true, codexLogin: jest.fn(async () => ({ authentication: 'login-detected' as const })) };
    const result = await detectSubscriptions(probes);
    expect(result.some(subscription => subscription.found)).toBe(false);
    expect(probes.codexLogin).not.toHaveBeenCalled();
  });

  it('counts a failing check as not found and never throws', async () => {
    const result = await byProvider({
      ...everythingThere(),
      codexLogin: async () => { throw new Error('unreadable'); },
      antigravityInstalled: () => { throw new Error('no runtime'); },
      claudeRuntime: async () => { throw new Error('no sdk'); },
    });
    expect(result.codex).toEqual({ provider: 'codex', found: false, ready: false });
    expect(result['antigravity-cli']).toEqual({ provider: 'antigravity-cli', found: false, ready: false });
    expect(result['claude-subscription']).toMatchObject({ found: true, ready: false, next: 'repair' });
    await expect(detectSubscriptions({ ...everythingThere(), hosted: () => { throw new Error('broken'); } }))
      .resolves.toEqual(expect.arrayContaining([expect.objectContaining({ found: false })]));
  });

  it('stops waiting for a check that hangs', async () => {
    jest.useFakeTimers();
    try {
      const pending = detectSubscriptions({
        ...everythingThere(),
        codexLogin: () => new Promise(() => undefined),
        claudeLogin: () => new Promise(() => undefined),
      });
      await jest.advanceTimersByTimeAsync(5_000);
      // Claude Code may start cold, so its answer gets longer.
      await jest.advanceTimersByTimeAsync(20_000);
      const [codex, claude] = await pending;
      expect(codex).toEqual({ provider: 'codex', found: false, ready: false });
      expect(claude).toEqual({ provider: 'claude-subscription', found: true, ready: false, next: 'paste-token' });
    } finally {
      jest.useRealTimers();
    }
  });

  it('never passes on anything a login check returns besides its state', async () => {
    const leaky = { authentication: 'login-detected', token: 'sk-SECRET-TOKEN', reasonCode: 'x' } as never;
    const result = await detectSubscriptions({ ...everythingThere(), codexLogin: async () => leaky });
    expect(JSON.stringify(result)).not.toContain('SECRET');
  });
});

describe('isClaudeCodeUsed', () => {
  const saved = process.env.CLAUDE_CONFIG_DIR;
  let root: string;
  beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-claude-config-')); });
  afterEach(async () => {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved;
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('is true only when Claude Code\'s settings folder exists', async () => {
    process.env.CLAUDE_CONFIG_DIR = root;
    expect(await isClaudeCodeUsed()).toBe(true);
    process.env.CLAUDE_CONFIG_DIR = path.join(root, 'missing');
    expect(await isClaudeCodeUsed()).toBe(false);
    const file = path.join(root, 'file');
    await fs.writeFile(file, '');
    process.env.CLAUDE_CONFIG_DIR = file;
    expect(await isClaudeCodeUsed()).toBe(false);
  });
});
