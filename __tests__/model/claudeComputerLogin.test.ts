/**
 * #1740: a Claude model without a token runs on the computer's own `claude`
 * login. Whether that works is asked of Claude Code itself, started exactly as
 * such a model starts it. The program is a stand-in: no real login is touched.
 */
import {
  claudeCodeProgram,
  isComputerClaudeLoginReady,
  reportsSubscriptionLogin,
  type ComputerClaudeLoginDependencies,
} from '@/backend/services/model/adapters/claudeComputerLogin';
import { computerClaudeLoginDirectory } from '@/backend/services/model/adapters/claudeRuntimeHome';
import { ensureWorkspaceDirs } from '@/utils/workspace';

const SIGNED_IN = JSON.stringify({
  loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: 'ada@example.com', subscriptionType: 'max',
});

function dependencies(output = SIGNED_IN) {
  return {
    mayUse: jest.fn(async () => true),
    program: jest.fn(async () => ({ command: '/bin/claude', args: [] })),
    run: jest.fn(async () => output),
  } satisfies ComputerClaudeLoginDependencies;
}

beforeAll(() => ensureWorkspaceDirs());

describe('reportsSubscriptionLogin', () => {
  it('is true only for a Claude subscription login', () => {
    expect(reportsSubscriptionLogin(SIGNED_IN)).toBe(true);
    expect(reportsSubscriptionLogin(JSON.stringify({ loggedIn: false, authMethod: 'none' }))).toBe(false);
    // An API-key login would bill the API, not the subscription.
    expect(reportsSubscriptionLogin(JSON.stringify({ loggedIn: true, authMethod: 'api_key' }))).toBe(false);
    expect(reportsSubscriptionLogin(JSON.stringify({ loggedIn: 'yes', authMethod: 'claude.ai' }))).toBe(false);
    expect(reportsSubscriptionLogin('')).toBe(false);
    expect(reportsSubscriptionLogin('Unknown command: auth')).toBe(false);
  });
});

it('asks only once for the report that stops FLUJO while it is made', async () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  const getReport = jest.spyOn(process.report, 'getReport').mockReturnValue({ header: { glibcVersionRuntime: '2.41' } });
  Object.defineProperty(process, 'platform', { ...platform, value: 'linux' });
  try {
    await claudeCodeProgram();
    await claudeCodeProgram();
    expect(getReport).toHaveBeenCalledTimes(1);
  } finally {
    Object.defineProperty(process, 'platform', platform);
    getReport.mockRestore();
  }
});

describe('isComputerClaudeLoginReady', () => {
  const saved = { token: process.env.CLAUDE_CODE_OAUTH_TOKEN, key: process.env.ANTHROPIC_API_KEY };
  afterEach(() => {
    if (saved.token === undefined) delete process.env.CLAUDE_CODE_OAUTH_TOKEN; else process.env.CLAUDE_CODE_OAUTH_TOKEN = saved.token;
    if (saved.key === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = saved.key;
  });

  it('asks Claude Code with the login a model without a token uses, and nothing else of the person\'s', async () => {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'inherited-token';
    process.env.ANTHROPIC_API_KEY = 'inherited-key';
    const deps = dependencies();
    expect(await isComputerClaudeLoginReady(deps)).toBe(true);
    const [program, args, { env, cwd }] = deps.run.mock.calls[0] as unknown as Parameters<ComputerClaudeLoginDependencies['run']>;
    expect(program).toEqual({ command: '/bin/claude', args: [] });
    expect(args).toEqual(['auth', 'status', '--json']);
    expect(env.CLAUDE_SECURESTORAGE_CONFIG_DIR).toBe(computerClaudeLoginDirectory());
    expect(env.CLAUDE_CONFIG_DIR).not.toBe(computerClaudeLoginDirectory());
    expect(cwd.startsWith(env.CLAUDE_CONFIG_DIR)).toBe(true);
    expect(env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN');
    expect(env).not.toHaveProperty('ANTHROPIC_API_KEY');
  });

  it('is false when Claude Code is not signed in to a subscription', async () => {
    expect(await isComputerClaudeLoginReady(dependencies(JSON.stringify({ loggedIn: false, authMethod: 'none' })))).toBe(false);
  });

  it('never starts Claude Code for a person who may not use the computer\'s sign-in', async () => {
    const deps = { ...dependencies(), mayUse: jest.fn(async () => false) };
    expect(await isComputerClaudeLoginReady(deps)).toBe(false);
    expect(deps.run).not.toHaveBeenCalled();
  });

  it('is false without Claude Code, and never throws', async () => {
    expect(await isComputerClaudeLoginReady({ ...dependencies(), program: async () => undefined })).toBe(false);
    expect(await isComputerClaudeLoginReady({ ...dependencies(), run: async () => { throw new Error('spawn failed'); } })).toBe(false);
    expect(await isComputerClaudeLoginReady({ ...dependencies(), mayUse: async () => { throw new Error('accounts unreadable'); } })).toBe(false);
  });
});
