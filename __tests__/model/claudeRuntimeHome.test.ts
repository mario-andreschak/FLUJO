import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { computerClaudeLoginDirectory, prepareClaudeRuntimeEnvironment } from '@/backend/services/model/adapters/claudeRuntimeHome';
import { runWithWorkspace } from '@/utils/workspace';

describe('Claude runtime home isolation', () => {
  let root: string;
  let previousDataDir: string | undefined;
  let previousConfigDir: string | undefined;
  let previousSecureStorageDir: string | undefined;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-claude-home-test-'));
    previousDataDir = process.env.FLUJO_DATA_DIR;
    previousConfigDir = process.env.CLAUDE_CONFIG_DIR;
    previousSecureStorageDir = process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR;
    process.env.FLUJO_DATA_DIR = root;
    process.env.CLAUDE_CONFIG_DIR = path.join(root, 'personal-claude');
    process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR = path.join(root, 'personal-secure-storage');
  });

  afterEach(async () => {
    if (previousDataDir === undefined) delete process.env.FLUJO_DATA_DIR;
    else process.env.FLUJO_DATA_DIR = previousDataDir;
    if (previousConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = previousConfigDir;
    if (previousSecureStorageDir === undefined) delete process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR;
    else process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR = previousSecureStorageDir;
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('creates distinct persistent homes and neutral working directories per workspace', async () => {
    const [runtimeA, runtimeB] = await Promise.all([
      runWithWorkspace('claude-runtime-a', () => prepareClaudeRuntimeEnvironment()),
      runWithWorkspace('claude-runtime-b', () => prepareClaudeRuntimeEnvironment()),
    ]);

    expect(runtimeA.home).toBe(path.join(root, 'workspaces', 'claude-runtime-a', 'db', 'claude-runtime'));
    expect(runtimeB.home).toBe(path.join(root, 'workspaces', 'claude-runtime-b', 'db', 'claude-runtime'));
    expect(runtimeA.home).not.toBe(runtimeB.home);
    expect(runtimeA.workingDirectory).toBe(path.join(runtimeA.home, 'workspace'));
    expect(runtimeB.workingDirectory).toBe(path.join(runtimeB.home, 'workspace'));
    await expect(fs.stat(runtimeA.workingDirectory)).resolves.toMatchObject({});
    await expect(fs.stat(runtimeB.workingDirectory)).resolves.toMatchObject({});

    expect(runtimeA.env.CLAUDE_CONFIG_DIR).toBe(runtimeA.home);
    expect(runtimeA.env.CLAUDE_SECURESTORAGE_CONFIG_DIR).toBe(runtimeA.home);
    expect(runtimeA.env.HOME).toBe(runtimeA.home);
    expect(runtimeA.env.USERPROFILE).toBe(runtimeA.home);
    expect(runtimeA.env.XDG_CONFIG_HOME).toBe(path.join(runtimeA.home, '.config'));
    expect(runtimeA.env.TMP).toBe(path.join(runtimeA.home, 'tmp'));
    expect(runtimeB.env.CLAUDE_CONFIG_DIR).toBe(runtimeB.home);
    expect(runtimeB.env.CLAUDE_SECURESTORAGE_CONFIG_DIR).toBe(runtimeB.home);
    expect(runtimeB.env.HOME).toBe(runtimeB.home);
    expect(runtimeA.env.CLAUDE_CONFIG_DIR).not.toBe(process.env.CLAUDE_CONFIG_DIR);
    expect(runtimeA.env.CLAUDE_SECURESTORAGE_CONFIG_DIR)
      .not.toBe(process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR);
  });

  it('lets a model without a token reach only the computer\'s Claude login, never its sessions or settings (#1740)', async () => {
    const runtime = await runWithWorkspace('claude-runtime-login', () => prepareClaudeRuntimeEnvironment({ computerLogin: true }));
    expect(runtime.env.CLAUDE_SECURESTORAGE_CONFIG_DIR).toBe(path.join(root, 'personal-secure-storage'));
    expect(runtime.env.CLAUDE_CONFIG_DIR).toBe(runtime.home);
    expect(runtime.env.HOME).toBe(runtime.home);
    expect(runtime.env.USERPROFILE).toBe(runtime.home);
  });
});

describe('computerClaudeLoginDirectory', () => {
  const home = path.join(path.sep, 'users', 'ada');

  it('is where Claude Code keeps the login by default', () => {
    expect(computerClaudeLoginDirectory({}, 'win32', home)).toBe(path.join(home, '.claude'));
    expect(computerClaudeLoginDirectory({}, 'linux', home)).toBe(path.join(home, '.claude'));
    // An empty value names the default Keychain item on macOS.
    expect(computerClaudeLoginDirectory({}, 'darwin', home)).toBe('');
  });

  it('follows the person\'s own Claude Code folders', () => {
    expect(computerClaudeLoginDirectory({ CLAUDE_CONFIG_DIR: '/work/claude' }, 'darwin', home)).toBe('/work/claude');
    expect(computerClaudeLoginDirectory({ CLAUDE_CONFIG_DIR: '/work/claude', CLAUDE_SECURESTORAGE_CONFIG_DIR: '/vault' }, 'linux', home))
      .toBe('/vault');
    // An empty secure-storage setting means Claude Code's default, whatever the config folder.
    expect(computerClaudeLoginDirectory({ CLAUDE_CONFIG_DIR: '/work/claude', CLAUDE_SECURESTORAGE_CONFIG_DIR: '' }, 'win32', home))
      .toBe(path.join(home, '.claude'));
  });
});
