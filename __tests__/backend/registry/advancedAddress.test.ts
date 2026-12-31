import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createWorkspace, DEFAULT_WORKSPACE, runWithWorkspace } from '@/utils/workspace';
import { getSettings, saveSettings, takeOverAdvancedRegistryAddress } from '@/backend/services/registry';
import { readRuntimeEnvironmentFile } from '@/backend/services/runtimeEnvironment';

const NAME = 'FLUJO_REGISTRY_BASE_URL';
const saved = { address: process.env[NAME], directory: process.env.FLUJO_RUNTIME_ENV_DIR };
let directory: string;

const settingsOf = (workspace: string) => runWithWorkspace(workspace, getSettings);

async function startedWith(address: string) {
  await fs.writeFile(path.join(directory, '.env.local'), [
    'OWN=kept', '# --- FLUJO managed runtime environment ---', 'FLUJO_PORT="4310"', `${NAME}="${address}"`,
    '# --- end FLUJO managed runtime environment ---', ''].join('\n'));
  process.env[NAME] = address;
}

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-package-address-'));
  process.env.FLUJO_RUNTIME_ENV_DIR = directory;
  await runWithWorkspace(DEFAULT_WORKSPACE, () => saveSettings(''));
});

afterEach(async () => {
  for (const [name, value] of [[NAME, saved.address], ['FLUJO_RUNTIME_ENV_DIR', saved.directory]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await fs.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('an address from Advanced moves beside the package account of every workspace and can be changed there', async () => {
  await createWorkspace('second');
  await startedWith('https://own.example.com');

  await takeOverAdvancedRegistryAddress();

  for (const workspace of [DEFAULT_WORKSPACE, 'second']) {
    expect(await settingsOf(workspace)).toMatchObject({ baseUrl: 'https://own.example.com', usingDefault: false });
    expect(await settingsOf(workspace)).not.toHaveProperty('setByAdministrator');
  }
  expect(await fs.readFile(path.join(directory, '.env.local'), 'utf8')).not.toContain(NAME);
  expect(await readRuntimeEnvironmentFile()).toMatchObject({ configured: { FLUJO_PORT: '4310' } });

  await runWithWorkspace(DEFAULT_WORKSPACE, () => saveSettings('https://other.example.com'));
  await takeOverAdvancedRegistryAddress();
  expect(await settingsOf(DEFAULT_WORKSPACE)).toMatchObject({ baseUrl: 'https://other.example.com' });
});

test('an address given to FLUJO from outside stays fixed', async () => {
  await startedWith('https://own.example.com');
  process.env[NAME] = 'https://company.example.com';

  await takeOverAdvancedRegistryAddress();

  expect(await settingsOf(DEFAULT_WORKSPACE)).toMatchObject({ baseUrl: 'https://company.example.com', setByAdministrator: true });
});
