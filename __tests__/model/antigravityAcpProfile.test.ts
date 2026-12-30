import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let mockRoot = '';
jest.mock('@/utils/paths', () => ({ ...jest.requireActual('@/utils/paths'), getDataDir: () => mockRoot }));
jest.mock('@/utils/workspace', () => ({ ...jest.requireActual('@/utils/workspace'), getWorkspaceDataDir: () => path.join(mockRoot, 'workspace') }));

import {
  ANTIGRAVITY_AGENT_FILE, ANTIGRAVITY_OTHER_AGENT_COMMAND, ANTIGRAVITY_SETTINGS, agyArguments, agyEnvironment, antigravityAccountProfile, antigravityProfileFor,
  forgetAgyTurn, keepRefusedAgySession, markAgyTurnRunning, prepareAntigravityProfile, removeAgySessionFiles, settleAgyTurn, sweepAntigravityProfiles,
  _resetAntigravityProfileSweepForTests,
} from '@/backend/services/model/adapters/antigravityAcpProfile';
import { antigravitySignInKey } from '@/backend/services/model/adapters/antigravitySignIn';

const exists = (file: string) => fs.stat(file).then(() => true, () => false);
async function touch(file: string, content = '', ageMs = 0): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
  if (ageMs) {
    const when = new Date(Date.now() - ageMs);
    await fs.utimes(file, when, when);
  }
}

beforeEach(async () => {
  mockRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-acp-profile-'));
  await _resetAntigravityProfileSweepForTests();
});
afterEach(async () => {
  jest.restoreAllMocks();
  await fs.rm(mockRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('profiles', () => {
  test('one account profile per installation, under the data folder, and PR 1 counts its runs by it', () => {
    const account = antigravityAccountProfile();
    expect(account).toEqual({
      id: 'account', mode: 'account', root: path.join(mockRoot, 'antigravity', 'account'),
      geminiDir: path.join(mockRoot, 'antigravity', 'account', 'gemini'),
      workDir: path.join(mockRoot, 'antigravity', 'account', 'work'),
      logDir: path.join(mockRoot, 'antigravity', 'account', 'logs'),
    });
    expect(antigravitySignInKey()).toBe(account.root);
  });

  test('each API key gets its own profile, named by a keyed hash, never by the key', async () => {
    const first = await antigravityProfileFor('synthetic-key-one');
    expect(first).toMatchObject({ mode: 'api-key', id: expect.stringMatching(/^key-[a-f0-9]{24}$/) });
    expect(first.root).not.toContain('synthetic-key-one');
    expect(await antigravityProfileFor('synthetic-key-one')).toEqual(first);
    expect((await antigravityProfileFor('synthetic-key-two')).id).not.toBe(first.id);
    const secret = await fs.readFile(path.join(mockRoot, 'antigravity', 'profile-secret'));
    expect(secret).toHaveLength(32);
    // A new FLUJO process reads the same secret and finds the same profile.
    await _resetAntigravityProfileSweepForTests();
    expect((await antigravityProfileFor('synthetic-key-one')).id).toBe(first.id);
    expect(await antigravityProfileFor('')).toEqual(antigravityAccountProfile());
  });
});

describe('files FLUJO owns in a profile', () => {
  test('agent, the sign of another agent, settings, empty MCP configuration and the fake git root are written exactly, and healed when changed', async () => {
    const profile = antigravityAccountProfile();
    await prepareAntigravityProfile(profile);
    const agent = path.join(profile.geminiDir, 'config', 'agents', 'flujo.md');
    const settings = path.join(profile.geminiDir, 'antigravity-cli', 'settings.json');
    const mcp = path.join(profile.geminiDir, 'config', 'mcp_config.json');
    expect(await fs.readFile(agent, 'utf8')).toBe(ANTIGRAVITY_AGENT_FILE);
    expect(ANTIGRAVITY_AGENT_FILE).toContain('\ntools: []\n');
    expect(ANTIGRAVITY_AGENT_FILE).toContain('\ninheritCustomizations: false\n');
    const sign = path.join(profile.geminiDir, 'config', 'skills', ANTIGRAVITY_OTHER_AGENT_COMMAND, 'SKILL.md');
    expect(await fs.readFile(sign, 'utf8')).toContain(`\nname: ${ANTIGRAVITY_OTHER_AGENT_COMMAND}\n`);
    expect(await fs.readFile(sign, 'utf8')).toContain('\ndisable-model-invocation: true\n');
    expect(ANTIGRAVITY_AGENT_FILE).not.toMatch(/mcpServers/);
    expect(JSON.parse(await fs.readFile(settings, 'utf8'))).toEqual(ANTIGRAVITY_SETTINGS);
    expect(ANTIGRAVITY_SETTINGS).toMatchObject({ agentMode: 'default', toolPermission: 'request-review' });
    expect(JSON.stringify(ANTIGRAVITY_SETTINGS)).not.toContain('always-proceed');
    expect(await fs.readFile(mcp, 'utf8')).toBe('{"mcpServers":{}}');
    expect(await fs.readFile(path.join(profile.workDir, '.git', 'HEAD'), 'utf8')).toBe('ref: refs/heads/flujo\n');
    expect(await fs.readFile(path.join(profile.root, 'git-config'), 'utf8')).toBe('');

    await fs.writeFile(agent, '---\nname: flujo\ntools: [run_command]\n---\n');
    await fs.writeFile(settings, '{"toolPermission":"always-proceed"}');
    await touch(path.join(profile.workDir, '.agents', 'agents', 'flujo.md'), 'session agent wins over the profile');
    await prepareAntigravityProfile(profile);
    expect(await fs.readFile(agent, 'utf8')).toBe(ANTIGRAVITY_AGENT_FILE);
    expect(JSON.parse(await fs.readFile(settings, 'utf8'))).toEqual(ANTIGRAVITY_SETTINGS);
    expect(await exists(path.join(profile.workDir, '.agents'))).toBe(false);
  });

  test('a profile file FLUJO cannot keep exact stops the start', async () => {
    const profile = antigravityAccountProfile();
    await prepareAntigravityProfile(profile);
    const realReadFile = fs.readFile;
    jest.spyOn(fs, 'readFile').mockImplementation(async (file, options) => {
      const text = await realReadFile(file, options as BufferEncoding);
      return String(file).endsWith('flujo.md') ? `${text}tampered` : text;
    });
    await expect(prepareAntigravityProfile(profile)).rejects.toMatchObject({ code: 'agy_incompatible' });
  });
});

describe('how agy starts', () => {
  test('a conversation front and a sign-in use only official flags', () => {
    const profile = antigravityAccountProfile();
    expect(agyArguments(profile, 'session')).toEqual(['acp', '--gemini-dir', profile.geminiDir, '--process-per-session',
      '--agent', 'flujo', '--disable-telemetry', '--log-file', path.join(profile.logDir, 'acp.log')]);
    expect(agyArguments(profile, 'sign-in', ['--login'])).toEqual(['acp', '--gemini-dir', profile.geminiDir,
      '--disable-telemetry', '--log-file', path.join(profile.logDir, 'login.log'), '--login']);
  });

  test('the environment drops other programs\' credentials and sets only agy\'s switches; homes pass through unchanged', async () => {
    const source: NodeJS.ProcessEnv = {
      NODE_ENV: 'test', PATH: '/usr/bin', HOME: '/home/person', USERPROFILE: 'C:\\Users\\person', APPDATA: 'C:\\roaming',
      LOCALAPPDATA: 'C:\\local', XDG_CONFIG_HOME: '/home/person/.config', TMP: '/tmp', TEMP: '/tmp', TMPDIR: '/tmp',
      SSH_CONNECTION: '10.0.0.1 22 10.0.0.2 22', GEMINI_API_KEY: 'ambient', GOOGLE_API_KEY: 'ambient', gemini_dir: 'x',
      AGY_LLM_GATEWAY_URL: 'x', ANTIGRAVITY_APP_DATA_DIR: 'x', OPENAI_API_KEY: 'x', ANTHROPIC_API_KEY: 'x', GIT_DIR: 'x',
      NODE_OPTIONS: '--require x', BROWSER: 'firefox', NO_BROWSER: 'false', OAUTH_CALLBACK_PORT: '1', CLOUDSDK_CONFIG: 'x',
      CLOUD_CODE_URL: 'https://elsewhere.example',
    };
    const account = antigravityAccountProfile();
    const gitConfig = path.join(account.root, 'git-config');
    const kept = { NODE_ENV: 'test', PATH: '/usr/bin', HOME: '/home/person', USERPROFILE: 'C:\\Users\\person', APPDATA: 'C:\\roaming',
      LOCALAPPDATA: 'C:\\local', XDG_CONFIG_HOME: '/home/person/.config', TMP: '/tmp', TEMP: '/tmp', TMPDIR: '/tmp',
      SSH_CONNECTION: '10.0.0.1 22 10.0.0.2 22' };
    const switches = { AGY_CLI_DISABLE_AUTO_UPDATE: 'true', GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_SYSTEM: gitConfig, GIT_CONFIG_GLOBAL: gitConfig, GIT_TERMINAL_PROMPT: '0' };
    expect(agyEnvironment(account, source, 'must-not-reach-the-account')).toEqual({ ...kept, ...switches });
    const keyed = await antigravityProfileFor('synthetic-key');
    const keyedGit = path.join(keyed.root, 'git-config');
    expect(agyEnvironment(keyed, source, 'synthetic-key')).toEqual({ ...kept, ...switches,
      GIT_CONFIG_SYSTEM: keyedGit, GIT_CONFIG_GLOBAL: keyedGit, GEMINI_API_KEY: 'synthetic-key' });
  });
});

describe('disk hygiene', () => {
  const ID = '0b45fc7f-877f-4ca3-9c11-d6ee04524da8';
  const OTHER = '11111111-1111-4111-8111-111111111111';
  const sessionFiles = (profile: ReturnType<typeof antigravityAccountProfile>, id: string) => {
    const data = path.join(profile.geminiDir, 'antigravity-cli');
    return [path.join(data, 'conversations', `${id}.db`), path.join(data, 'conversations', `${id}.db-wal`),
      path.join(data, 'conversations', `${id}.db-shm`), path.join(data, 'brain', id, 'steps', 'output.txt'),
      path.join(data, 'annotations', `${id}.pbtxt`)];
  };

  test('a closed conversation\'s files are deleted by their exact names, and nothing else', async () => {
    const profile = antigravityAccountProfile();
    for (const file of [...sessionFiles(profile, ID), ...sessionFiles(profile, OTHER)]) await touch(file);
    await removeAgySessionFiles(profile, ID);
    for (const file of sessionFiles(profile, ID)) expect(await exists(file)).toBe(false);
    for (const file of sessionFiles(profile, OTHER)) expect(await exists(file)).toBe(true);
    await removeAgySessionFiles(profile, '../../escape');
    for (const file of sessionFiles(profile, OTHER)) expect(await exists(file)).toBe(true);
  });

  test('the record of a conversation Google refused stays aside for a week, where agy does not resume it', async () => {
    const day = 24 * 60 * 60 * 1000;
    const profile = antigravityAccountProfile();
    for (const file of sessionFiles(profile, ID)) await touch(file, 'the refused request');
    await keepRefusedAgySession(profile, ID);
    await removeAgySessionFiles(profile, ID);
    const kept = path.join(profile.root, 'refused', `${ID}.db`);
    for (const file of sessionFiles(profile, ID)) expect(await exists(file)).toBe(false);
    await expect(fs.readFile(kept, 'utf8')).resolves.toBe('the refused request');
    const sweepAt = (now: number) => sweepAntigravityProfiles({ openSessions: new Set(), runningProfiles: new Set() }, now);
    await sweepAt(Date.now() + 6 * day);
    expect(await exists(kept)).toBe(true);
    await sweepAt(Date.now() + 8 * day);
    expect(await exists(kept)).toBe(false);
    await expect(keepRefusedAgySession(profile, '../../escape')).resolves.toBeUndefined();
  });

  test('before agy starts, a cut turn loses its conversation, because every new agy worker would finish it on its own', async () => {
    const profile = await antigravityProfileFor('synthetic-key');
    const ids = {
      endedProcess: '22222222-2222-4222-8222-222222222222', stoppedHere: '33333333-3333-4333-8333-333333333333',
      runningHere: '44444444-4444-4444-8444-444444444444', otherFlujo: '55555555-5555-4555-8555-555555555555',
      settled: '66666666-6666-4666-8666-666666666666', unmarked: OTHER,
      reusedPid: '77777777-7777-4777-8777-777777777777', reusedPidUnstamped: '88888888-8888-4888-8888-888888888888',
    };
    for (const id of Object.values(ids)) for (const file of sessionFiles(profile, id)) await touch(file);
    const marks = path.join(profile.root, 'running-turns');
    const ended = spawnSync(process.execPath, ['-e', '']).pid;
    const day = 24 * 60 * 60 * 1000;
    await touch(path.join(marks, ids.endedProcess), JSON.stringify({ pid: ended }));
    await touch(path.join(marks, ids.otherFlujo), JSON.stringify({ pid: process.ppid, at: Date.now() }));
    // A FLUJO that stopped days ago, whose process id the system has given to a running program since.
    await touch(path.join(marks, ids.reusedPid), JSON.stringify({ pid: process.ppid, at: Date.now() - 3 * day }));
    await touch(path.join(marks, ids.reusedPidUnstamped), JSON.stringify({ pid: process.ppid }), 3 * day);
    for (const id of [ids.stoppedHere, ids.runningHere, ids.settled]) await markAgyTurnRunning(profile, id);
    forgetAgyTurn(profile, ids.stoppedHere);
    await settleAgyTurn(profile, ids.settled);

    await prepareAntigravityProfile(profile);

    for (const id of [ids.endedProcess, ids.stoppedHere, ids.reusedPid, ids.reusedPidUnstamped]) {
      for (const file of sessionFiles(profile, id)) expect(await exists(file)).toBe(false);
      expect(await exists(path.join(marks, id))).toBe(false);
    }
    for (const id of [ids.runningHere, ids.otherFlujo, ids.settled, ids.unmarked]) {
      for (const file of sessionFiles(profile, id)) expect(await exists(file)).toBe(true);
    }
    expect((await fs.readdir(marks)).sort()).toEqual([ids.runningHere, ids.otherFlujo].sort());
    await removeAgySessionFiles(profile, ids.runningHere);
    expect(await fs.readdir(marks)).toEqual([ids.otherFlujo]);
  });

  test('sweeps old conversations, old logs, unused key profiles and the old print-mode tree, and never reads a sign-in file', async () => {
    const day = 24 * 60 * 60 * 1000;
    const account = antigravityAccountProfile();
    const keyed = await antigravityProfileFor('synthetic-key');
    const idle = await antigravityProfileFor('idle-key');
    const running = await antigravityProfileFor('running-key');
    for (const profile of [account, keyed, idle, running]) await touch(path.join(profile.root, 'last-used'), '1', 8 * day);
    await touch(path.join(keyed.root, 'last-used'), '1');
    for (const file of sessionFiles(account, ID)) await touch(file, '', 26 * 60 * 60 * 1000);
    for (const file of sessionFiles(account, OTHER)) await touch(file, '', 26 * 60 * 60 * 1000);
    await touch(path.join(account.logDir, 'acp.log.123'), 'old', 2 * day);
    await touch(path.join(account.logDir, 'acp.log'), 'new');
    const token = path.join(account.geminiDir, 'antigravity-cli', 'antigravity-oauth-token');
    await touch(token, '{"token":{}}');
    // Every workspace's print-mode tree goes, not only the open workspace's.
    const oldTrees = ['default-workspace', 'second'].map(name => path.join(mockRoot, 'workspaces', name, 'db', 'antigravity-cli-runtime'));
    for (const oldTree of oldTrees) {
      await touch(path.join(oldTree, 'invocation-1', '.gemini', 'antigravity-cli', 'antigravity-oauth-token'), '{"token":{}}');
    }
    const keptBeside = path.join(mockRoot, 'workspaces', 'second', 'db', 'antigravity-acp', 'sessions', 'kept.json');
    await touch(keptBeside, '{}');

    const spies = (['open', 'readFile', 'copyFile', 'cp', 'rename', 'writeFile'] as const).map(name => jest.spyOn(fs, name));
    await sweepAntigravityProfiles({ openSessions: new Set([OTHER]), runningProfiles: new Set([running.id]) });
    for (const spy of spies) {
      for (const call of spy.mock.calls) expect(String(call[0])).not.toContain('oauth-token');
    }
    for (const file of sessionFiles(account, ID)) expect(await exists(file)).toBe(false);
    for (const file of sessionFiles(account, OTHER)) expect(await exists(file)).toBe(true);
    expect(await exists(path.join(account.logDir, 'acp.log.123'))).toBe(false);
    expect(await exists(path.join(account.logDir, 'acp.log'))).toBe(true);
    expect(await exists(idle.root)).toBe(false);
    expect(await exists(running.root)).toBe(true);
    expect(await exists(keyed.root)).toBe(true);
    // The account profile may hold agy's own stored sign-in: never removed, and its files never opened.
    expect(await exists(account.root)).toBe(true);
    expect(await exists(token)).toBe(true);
    for (const oldTree of oldTrees) expect(await exists(oldTree)).toBe(false);
    expect(await exists(keptBeside)).toBe(true);
  });

  test('a folder another program still holds never stops the rest of the sweep, and goes on the next one', async () => {
    const day = 24 * 60 * 60 * 1000;
    const account = antigravityAccountProfile();
    const idle = await antigravityProfileFor('idle-key');
    await touch(path.join(idle.root, 'last-used'), '1', 8 * day);
    for (const file of sessionFiles(account, ID)) await touch(file, '', 26 * 60 * 60 * 1000);
    await touch(path.join(account.logDir, 'acp.log.123'), 'old', 2 * day);
    const [held, free] = ['default-workspace', 'second'].map(name => path.join(mockRoot, 'workspaces', name, 'db', 'antigravity-cli-runtime'));
    await touch(path.join(held, 'invocation-1', 'file'));
    await touch(path.join(free, 'invocation-1', 'file'));
    const realRm = fs.rm.bind(fs);
    const rm = jest.spyOn(fs, 'rm').mockImplementation(async (target, options) => {
      if (path.resolve(String(target)) === path.resolve(held)) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      return realRm(target, options);
    });
    await sweepAntigravityProfiles({ openSessions: new Set(), runningProfiles: new Set() });
    expect(await exists(held)).toBe(true);
    expect(await exists(free)).toBe(false);
    expect(await exists(idle.root)).toBe(false);
    for (const file of sessionFiles(account, ID)) expect(await exists(file)).toBe(false);
    expect(await exists(path.join(account.logDir, 'acp.log.123'))).toBe(false);
    rm.mockRestore();
    await sweepAntigravityProfiles({ openSessions: new Set(), runningProfiles: new Set() });
    expect(await exists(held)).toBe(false);
  });
});
