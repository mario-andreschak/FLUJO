import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

let testRoot = '';
const savedRuntimeEnvironmentDir = process.env.FLUJO_RUNTIME_ENV_DIR;

jest.mock('@/utils/paths', () => ({
  getAppDir: () => testRoot,
  getInstallMode: () => 'git',
}));

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null }));

import { NextRequest } from 'next/server';
import { getExposureMode } from '@/utils/http/exposureMode';
import { PATCH } from '@/app/api/runtime-environment/route';
import {
  readRuntimeEnvironmentFile,
  runtimeEnvironmentFile,
  saveRuntimeValue,
  writeRuntimeEnvironmentFile,
} from '@/backend/services/runtimeEnvironment';

describe('runtime environment settings file', () => {
  beforeEach(async () => {
    delete process.env.FLUJO_RUNTIME_ENV_DIR;
    testRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-runtime-env-'));
  });

  afterEach(async () => {
    await fs.rm(testRoot, { recursive: true, force: true });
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
      await Promise.all([saveRuntimeValue('FLUJO_PORT', '4310'), saveRuntimeValue('FLUJO_OLLAMA_URL', 'http://box:11434')]);
      await expect(readRuntimeEnvironmentFile()).resolves.toMatchObject({
        configured: { FLUJO_PORT: '4310', FLUJO_OLLAMA_URL: 'http://box:11434' },
      });
    });

    it.each(['box:11434', 'file:///etc/passwd', 'http://name:secret@box'])('refuses %s', async (value) => {
      await expect(saveRuntimeValue('FLUJO_OLLAMA_URL', value)).resolves.toBe('invalid');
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
