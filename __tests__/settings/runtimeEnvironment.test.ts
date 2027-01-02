import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import { pathToFileURL } from 'node:url';

let testRoot = '';
const savedRuntimeEnvironmentDir = process.env.FLUJO_RUNTIME_ENV_DIR;

jest.mock('@/utils/paths', () => ({
  getAppDir: () => testRoot,
  getDataDir: () => testRoot,
  getInstallMode: () => 'git',
}));

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null }));

import { NextRequest } from 'next/server';
import { freePort } from '../helpers/freePort';
import { getExposureMode } from '@/utils/http/exposureMode';
import { GET, PATCH } from '@/app/api/runtime-environment/route';
import { noteThisStart, tellNewAddress, whereItMoves } from '@/backend/services/theStart';
import { followWorkspaceChanges } from '@/utils/workspaceChanges';
import { problemWith } from '@/shared/runtimeEnvironment';
import {
  readRuntimeEnvironmentFile,
  runtimeEnvironmentFile,
  saveRuntimeValue,
  writeRuntimeEnvironmentFile,
} from '@/backend/services/runtimeEnvironment';

it('a test neither reads nor changes the start values of the checkout', () => {
  expect(savedRuntimeEnvironmentDir).toContain('flujo-jest-data-');
});

describe('runtime environment settings file', () => {
  beforeEach(async () => {
    delete process.env.FLUJO_RUNTIME_ENV_DIR;
    testRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-runtime-env-'));
  });

  afterEach(async () => {
    await fs.rm(testRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    if (savedRuntimeEnvironmentDir === undefined) delete process.env.FLUJO_RUNTIME_ENV_DIR;
    else process.env.FLUJO_RUNTIME_ENV_DIR = savedRuntimeEnvironmentDir;
  });

  it('writes and reads quoted values while preserving unmanaged dotenv content', async () => {
    await fs.writeFile(runtimeEnvironmentFile(), 'UNMANAGED=value\n# keep this\n', 'utf8');

    await writeRuntimeEnvironmentFile({
      FLUJO_PORT: '4310',
      FLUJO_MCP_APP_HOST_ORIGINS: 'host one,host-two',
    });

    const contents = await fs.readFile(runtimeEnvironmentFile(), 'utf8');
    expect(contents).toContain('UNMANAGED=value');
    expect(contents).toContain('# keep this');
    expect(contents).toContain('FLUJO_PORT="4310"');
    expect(contents).toContain('FLUJO_MCP_APP_HOST_ORIGINS="host one,host-two"');
    await expect(readRuntimeEnvironmentFile()).resolves.toMatchObject({
      configured: {
        FLUJO_PORT: '4310',
        FLUJO_MCP_APP_HOST_ORIGINS: 'host one,host-two',
      },
    });
  });

  it('keeps Unicode line and paragraph separators escaped on one line', async () => {
    const value = 'host\u2028one,host\u2029two';
    await writeRuntimeEnvironmentFile({ FLUJO_MCP_APP_HOST_ORIGINS: value });

    const contents = await fs.readFile(runtimeEnvironmentFile(), 'utf8');
    expect(contents).not.toMatch(/[\u2028\u2029]/);
    expect(contents).toContain('FLUJO_MCP_APP_HOST_ORIGINS="host\\u2028one,host\\u2029two"');
    await expect(readRuntimeEnvironmentFile()).resolves.toMatchObject({
      configured: { FLUJO_MCP_APP_HOST_ORIGINS: value },
    });
  });

  it('removes blank managed values and rejects unknown names', async () => {
    await writeRuntimeEnvironmentFile({ FLUJO_PORT: '4310' });
    await writeRuntimeEnvironmentFile({ FLUJO_PORT: '' });
    await expect(readRuntimeEnvironmentFile()).resolves.toMatchObject({ configured: {} });
    await expect(writeRuntimeEnvironmentFile({ PATH: 'nope' })).rejects.toThrow(
      'Unsupported environment variable: PATH',
    );
  });

  describe('an address changed in the app', () => {
    const before = process.env.FLUJO_OLLAMA_URL;
    beforeEach(() => { delete process.env.FLUJO_OLLAMA_URL; });
    afterEach(() => {
      if (before === undefined) delete process.env.FLUJO_OLLAMA_URL;
      else process.env.FLUJO_OLLAMA_URL = before;
    });

    it('works at once, survives a restart and leaves the other values alone', async () => {
      await writeRuntimeEnvironmentFile({ FLUJO_PORT: '4310' });
      await expect(saveRuntimeValue('FLUJO_OLLAMA_URL', ' http://box:11434 ')).resolves.toBe('saved');
      expect(process.env.FLUJO_OLLAMA_URL).toBe('http://box:11434');
      await expect(readRuntimeEnvironmentFile()).resolves.toMatchObject({
        configured: { FLUJO_PORT: '4310', FLUJO_OLLAMA_URL: 'http://box:11434' },
      });
      await expect(saveRuntimeValue('FLUJO_OLLAMA_URL', '')).resolves.toBe('saved');
      expect(process.env.FLUJO_OLLAMA_URL).toBeUndefined();
    });

    it('never replaces the address the administrator gave', async () => {
      process.env.FLUJO_OLLAMA_URL = 'http://admin:11434';
      await expect(saveRuntimeValue('FLUJO_OLLAMA_URL', 'http://box:11434')).resolves.toBe('set-by-administrator');
      await writeRuntimeEnvironmentFile({ FLUJO_OLLAMA_URL: 'http://box:11434' });
      expect(process.env.FLUJO_OLLAMA_URL).toBe('http://admin:11434');
    });

    it('keeps every one of several values saved at the same moment', async () => {
      const port = String(await freePort());
      await Promise.all([saveRuntimeValue('FLUJO_PORT', port), saveRuntimeValue('FLUJO_OLLAMA_URL', 'http://box:11434')]);
      await expect(readRuntimeEnvironmentFile()).resolves.toMatchObject({
        configured: { FLUJO_PORT: port, FLUJO_OLLAMA_URL: 'http://box:11434' },
      });
    });

    it.each(['box:11434', 'file:///etc/passwd', 'http://name:secret@box'])('refuses %s', async (value) => {
      await expect(saveRuntimeValue('FLUJO_OLLAMA_URL', value)).resolves.toBe('address');
      expect(process.env.FLUJO_OLLAMA_URL).toBeUndefined();
    });
  });

  it('does not save an address app views cannot use from the page it was entered on', async () => {
    const name = 'FLUJO_MCP_APP_SANDBOX_PUBLIC_URL';
    const mode = process.env.FLUJO_EXPOSURE_MODE;
    delete process.env.FLUJO_EXPOSURE_MODE;
    const save = (value: string) => PATCH(new NextRequest('http://localhost:4200/api/runtime-environment', {
      method: 'PATCH', headers: { host: 'localhost:4200' },
      body: JSON.stringify({ name, value, page: 'https://flujo.example.test' }),
    }));
    try {
      for (const value of ['https://flujo.example.test', 'https://example.test/{app}', 'http://apps.example.test']) {
        const refused = await save(value);
        expect([refused.status, await refused.json()]).toEqual([400, { error: 'App views cannot use this address.', code: 'address-unusable' }]);
      }
      expect(process.env[name]).toBeUndefined();
      expect((await save('https://apps.example.test')).status).toBe(200);
      expect(process.env[name]).toBe('https://apps.example.test');
      expect(getExposureMode()).toBe('localhost');
      expect((await save('')).status).toBe(200);
      expect(process.env[name]).toBeUndefined();
    } finally {
      delete process.env[name];
      if (mode === undefined) delete process.env.FLUJO_EXPOSURE_MODE;
      else process.env.FLUJO_EXPOSURE_MODE = mode;
    }
  });

  const localRequest = (body?: object) => new NextRequest('http://localhost:4200/api/runtime-environment', {
    method: body ? 'PATCH' : 'GET', headers: { host: 'localhost:4200' }, ...(body ? { body: JSON.stringify(body) } : {}),
  });

  it.each([
    ['FLUJO_PORT', '80a', 'invalid'],
    ['FLUJO_PORT', '0', 'invalid'],
    ['FLUJO_PORT', '99999', 'invalid'],
    ['FLUJO_MCP_APP_SANDBOX_PORT', 'abc', 'invalid'],
    ['FLUJO_BASE_URL', 'flujo.example', 'address'],
    ['FLUJO_MCP_APP_HOST_ORIGINS', 'https://one.example,two', 'addresses'],
    ['FLUJO_DATA_DIR', 'my data', 'folder'],
    ['CODEX_HOME', './codex', 'folder'],
    ['FLUJO_FS_ROOTS', 'here', 'folders'],
    ['FLUJO_EXPOSURE_MODE', 'everybody', 'reach'],
    ['NODE_TLS_REJECT_UNAUTHORIZED', 'no', 'zeroOrOne'],
  ])('says in the field and at the server why %s cannot be "%s"', async (name, value, problem) => {
    expect(problemWith(name, value, process.platform === 'win32')).toBe(problem);
    const refused = await PATCH(localRequest({ name, value }));
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ code: `value-${problem}` });
    expect((await readRuntimeEnvironmentFile()).configured).toEqual({});
  });

  it.each([
    ['FLUJO_DATA_DIR', 'C:\\Data', true], ['FLUJO_DATA_DIR', '\\\\nas\\data', true], ['FLUJO_DATA_DIR', '/data', false], ['PLAYWRIGHT_BROWSERS_PATH', '0', false],
    ['FLUJO_FS_ROOTS', 'C:\\one;D:\\two', true], ['FLUJO_FS_ROOTS', '/one:/two', false], ['FLUJO_MCP_APP_SANDBOX_PUBLIC_URL', 'https://{app}.example.test', false], ['FLUJO_PORT', '', false],
  ])('takes %s "%s"', (name, value, isWindows) => {
    expect(problemWith(name, value, isWindows)).toBeUndefined();
  });

  it('says at once what only this computer can tell', async () => {
    const other = createServer();
    await new Promise<void>((resolve) => { other.listen(0, '127.0.0.1', resolve); });
    const port = String((other.address() as AddressInfo).port);
    try {
      await expect(saveRuntimeValue('FLUJO_PORT', port)).resolves.toBe('taken');
    } finally {
      other.close();
    }
    await expect(saveRuntimeValue('FLUJO_PORT', port)).resolves.toBe('saved');
    await expect(saveRuntimeValue('NODE_EXTRA_CA_CERTS', path.join(testRoot, 'nowhere.pem'))).resolves.toBe('file');
    await expect(saveRuntimeValue('NODE_OPTIONS', '--not-an-option')).resolves.toBe('nodeOptions');
    await expect(saveRuntimeValue('NODE_OPTIONS', '--max-old-space-size=4096')).resolves.toBe('saved');
  });

  describe('what the page hears about the last start', () => {
    const start = (told: object) => {
      process.env.FLUJO_RUNTIME_ENV_DIR = testRoot;
      process.env.FLUJO_START = JSON.stringify({ port: '4200', given: [], leftOut: [], usualFolder: testRoot, ...told });
      delete (globalThis as { __flujoStart?: { start?: unknown } }).__flujoStart?.start;
      return noteThisStart();
    };
    const heard = async () => (await (await GET(localRequest())).json()).start;
    afterEach(() => { delete process.env.FLUJO_START; });

    it('a value left out stays said until the person decides, then nothing waits', async () => {
      await writeRuntimeEnvironmentFile({ FLUJO_PORT: '99999' });
      const leftOut = [{ name: 'FLUJO_PORT', value: '99999', why: 'invalid' }];
      await start({ leftOut });
      await expect(heard()).resolves.toMatchObject({ port: '4200', leftOut, waiting: [] });
      await saveRuntimeValue('FLUJO_PORT', '4200');
      await expect(heard()).resolves.toMatchObject({ leftOut: [], waiting: [] });
    });

    it('a wrong port in a line of the person\'s own is said too, until the person decides', async () => {
      await fs.writeFile(runtimeEnvironmentFile(), 'FLUJO_PORT=80a\n');
      const leftOut = [{ name: 'FLUJO_PORT', value: '80a', why: 'invalid' }];
      await start({ leftOut });
      await expect(heard()).resolves.toMatchObject({ leftOut });
      await saveRuntimeValue('FLUJO_PORT', '4200');
      await expect(heard()).resolves.toMatchObject({ leftOut: [] });
    });

    it('names what counts from the next start on, unless it was set where FLUJO is started', async () => {
      await start({ given: ['FLUJO_DATA_DIR'] });
      await writeRuntimeEnvironmentFile({ FLUJO_PORT: '4310', FLUJO_DATA_DIR: '/elsewhere', CODEX_HOME: '/codex', FLUJO_OLLAMA_URL: 'http://box:11434' });
      await expect(heard()).resolves.toMatchObject({ waiting: ['FLUJO_PORT', 'CODEX_HOME'] });
      delete process.env.FLUJO_OLLAMA_URL;
    });

    it('tells every window the new address before FLUJO ends, and nothing when it stays', async () => {
      await start({});
      const topics: string[] = [];
      const stop = followWorkspaceChanges((topic) => topics.push(topic));
      tellNewAddress((await readRuntimeEnvironmentFile()).configured);
      expect(topics).toEqual([]);
      const port = String(await freePort());
      await expect(saveRuntimeValue('FLUJO_PORT', port)).resolves.toBe('saved');
      tellNewAddress((await readRuntimeEnvironmentFile()).configured);
      stop();
      expect(topics).toContain('address');
      expect(whereItMoves()).toEqual({ from: '4200', to: port });
    });
  });

  it('loads .env.local before launcher-level values are read', async () => {
    await fs.writeFile(path.join(testRoot, '.env.local'), 'FLUJO_PORT=4312\n', 'utf8');
    const launcherUrl = pathToFileURL(path.join(process.cwd(), 'scripts', 'launch-next.mjs')).href;
    const program = `
      import { loadLaunchEnvironment } from ${JSON.stringify(launcherUrl)};
      loadLaunchEnvironment(process.argv[1], false);
      process.stdout.write(process.env.FLUJO_PORT || 'missing');
    `;
    const cleanEnv = {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([name, value]) => (
          name !== 'FLUJO_PORT'
          && name !== '__NEXT_PROCESSED_ENV'
          && value !== undefined
        )),
      ),
      NODE_ENV: 'production',
    } as NodeJS.ProcessEnv;
    expect(execFileSync(
      process.execPath,
      ['--input-type=module', '--eval', program, testRoot],
      { cwd: process.cwd(), encoding: 'utf8', env: cleanEnv },
    )).toBe('4312');
  });
});
