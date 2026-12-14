const store = new Map<string, unknown>();
jest.mock('@/utils/storage/backend', () => ({
  loadItem: jest.fn(async (key: string, fallback: unknown) => (store.has(key) ? store.get(key) : fallback)),
  saveItem: jest.fn(async (key: string, value: unknown) => { store.set(key, value); }),
}));
// Encryption itself is covered in __tests__/encryption; here: what is stored is never the plain token.
jest.mock('@/utils/encryption', () => ({
  encryptApiKey: jest.fn(async (value: string) => `encrypted:${Buffer.from(value).toString('base64')}`),
  decryptApiKey: jest.fn(async (value: string) => value.startsWith('encrypted:') ? Buffer.from(value.slice(10), 'base64').toString() : '********'),
}));

import { fleetsConfigured, readFleetSettings, resolveFleetsConfig, saveFleetSettings } from '@/backend/services/factory/fleetsConfig';

const VIEWER = 'fleetview0123456789abcdefABCDEF_-fleetview';
const CONTROL = 'fleetcontrol0123456789abcdefABCDEF_-control';
const URL_A = 'http://127.0.0.1:4344/v1/fleets';

beforeEach(() => store.clear());

test('without a setting, the environment as before (and the control token from it)', async () => {
  expect(await resolveFleetsConfig({})).toBeNull();
  expect(await fleetsConfigured({})).toBe(false);
  const env = { FACTORY_FLEETS_URL: URL_A, FACTORY_FLEETS_TOKEN: VIEWER, FACTORY_FLEETS_CONTROL_TOKEN: CONTROL, FACTORY_FLEETS_BY: 'Mario' };
  expect(await fleetsConfigured(env)).toBe(true);
  expect(await resolveFleetsConfig(env)).toMatchObject({ source: 'environment', viewerToken: VIEWER, controlToken: CONTROL, by: 'Mario' });
  expect(await readFleetSettings(env)).toEqual({ source: 'environment', url: URL_A, hasViewerToken: true, hasControlToken: true, by: 'Mario', fleets: {} });
  await expect(resolveFleetsConfig({ ...env, FACTORY_FLEETS_URL: 'http://example.com:4344/v1/fleets' })).rejects.toThrow('FACTORY_CONFIG_INVALID');
  await expect(resolveFleetsConfig({ ...env, FACTORY_FLEETS_CONTROL_TOKEN: 'short' })).rejects.toThrow('FACTORY_CONFIG_INVALID');
});

test('a saved setting wins over the environment, with the tokens stored encrypted and never shown', async () => {
  const view = await saveFleetSettings({ url: URL_A, viewerToken: VIEWER, controlToken: CONTROL, by: 'Mario',
    fleets: { 'velita-a': { policy: 'policy/velita-swarm', repo: 'flujo-app/velita' }, 'bad/name': { policy: 'policy/x' }, 'velita-b': { policy: 'not-a-policy' } } });
  expect(view).toEqual({ source: 'setting', url: URL_A, hasViewerToken: true, hasControlToken: true, by: 'Mario', fleets: { 'velita-a': { policy: 'policy/velita-swarm', repo: 'flujo-app/velita' } } });
  expect(JSON.stringify([...store.values()])).not.toContain(VIEWER);
  expect(JSON.stringify([...store.values()])).not.toContain(CONTROL);
  const config = await resolveFleetsConfig({ FACTORY_FLEETS_URL: 'http://127.0.0.1:9999/v1/fleets', FACTORY_FLEETS_TOKEN: 'x'.repeat(40) });
  expect(config).toMatchObject({ source: 'setting', viewerToken: VIEWER, controlToken: CONTROL, by: 'Mario' });
  expect(config!.url.href).toBe(URL_A);
});

test('a token left empty keeps the stored one; null removes the control token', async () => {
  await saveFleetSettings({ url: URL_A, viewerToken: VIEWER, controlToken: CONTROL });
  expect(await saveFleetSettings({ url: URL_A, by: 'Owner' })).toMatchObject({ hasViewerToken: true, hasControlToken: true, by: 'Owner' });
  expect(await saveFleetSettings({ url: URL_A, viewerToken: '', controlToken: null })).toMatchObject({ hasViewerToken: true, hasControlToken: false });
  expect((await resolveFleetsConfig({}))!.controlToken).toBeNull();
});

test('a stored token is never sent to a new address it was not entered for', async () => {
  await saveFleetSettings({ url: URL_A, viewerToken: VIEWER, controlToken: CONTROL });
  await expect(saveFleetSettings({ url: 'https://fleets.example/v1/fleets' })).rejects.toThrow('Enter the viewer token');
  const moved = await saveFleetSettings({ url: 'https://fleets.example/v1/fleets', viewerToken: VIEWER.replace('a', 'b') });
  expect(moved).toMatchObject({ url: 'https://fleets.example/v1/fleets', hasViewerToken: true, hasControlToken: false });
});

test('refuses a bad address or token, and a control token equal to the viewer token', async () => {
  for (const url of ['http://example.com:4344/v1/fleets', 'http://127.0.0.1/v1/fleets', 'https://x.example/v1/other', 'https://u:p@x.example/v1/fleets', 'javascript:alert(1)']) {
    await expect(saveFleetSettings({ url, viewerToken: VIEWER })).rejects.toThrow('fleet view server');
  }
  await expect(saveFleetSettings({ url: URL_A, viewerToken: 'short' })).rejects.toThrow('32 to 256');
  await expect(saveFleetSettings({ url: URL_A, viewerToken: VIEWER, controlToken: VIEWER })).rejects.toThrow('differ');
  await saveFleetSettings({ url: URL_A, viewerToken: VIEWER });
  await expect(saveFleetSettings({ url: URL_A, controlToken: VIEWER })).rejects.toThrow('differ');
  await expect(saveFleetSettings({ url: URL_A, viewerToken: null })).rejects.toThrow('viewer token is needed');
});

test('an empty address removes the setting, so the environment applies again', async () => {
  await saveFleetSettings({ url: URL_A, viewerToken: VIEWER });
  expect(await saveFleetSettings({ url: '' })).toMatchObject({ source: 'none' });
  expect(await resolveFleetsConfig({})).toBeNull();
});
