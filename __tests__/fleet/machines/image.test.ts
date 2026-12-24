import { compareVersions, flujoVersion, imageVersion, officialImage } from '@/backend/services/fleet/providers/image';
import { installFakeFetch, json, type FakeRoute } from './fakeHttp';

const DIGEST = `sha256:${'a'.repeat(64)}`;
const TOKEN: FakeRoute = { method: 'GET', match: /^https:\/\/ghcr\.io\/token\?/, reply: json(200, { token: 'registry-token' }) };

let restore: (() => void) | undefined;
const override = process.env.FLUJO_FLEET_IMAGE;
beforeEach(() => { delete process.env.FLUJO_FLEET_IMAGE; });
afterEach(() => {
  restore?.();
  restore = undefined;
  if (override === undefined) delete process.env.FLUJO_FLEET_IMAGE;
  else process.env.FLUJO_FLEET_IMAGE = override;
});
function fake(routes: FakeRoute[]) {
  const installed = installFakeFetch(routes);
  restore = installed.restore;
  return installed.calls;
}

test('a published version is pinned by its digest', async () => {
  const version = await flujoVersion();
  const calls = fake([TOKEN, { method: 'HEAD', match: /\/manifests\//, reply: new Response(null, { status: 200, headers: { 'docker-content-digest': DIGEST } }) }]);
  expect(await officialImage()).toBe(`ghcr.io/mario-andreschak/flujo:${version}@${DIGEST}`);
  expect(calls[1]).toMatchObject({ method: 'HEAD', url: `https://ghcr.io/v2/mario-andreschak/flujo/manifests/${version}`, headers: { authorization: 'Bearer registry-token' } });
});

test('a version the registry does not have is refused at once with what to do', async () => {
  const version = await flujoVersion();
  fake([TOKEN, { method: 'HEAD', match: /\/manifests\//, reply: new Response(null, { status: 404 }) }]);
  await expect(officialImage()).rejects.toMatchObject({
    problem: {
      code: 'IMAGE_NOT_PUBLISHED', message: expect.stringContaining(`FLUJO ${version}`),
      detail: expect.stringContaining(`ghcr.io/mario-andreschak/flujo:${version}`), action: expect.stringContaining('FLUJO_FLEET_IMAGE'),
    },
  });
});

test('a registry that cannot be reached does not stop anything: the tag is used', async () => {
  const version = await flujoVersion();
  fake([]);
  expect(await officialImage()).toBe(`ghcr.io/mario-andreschak/flujo:${version}`);
});

test('FLUJO_FLEET_IMAGE is used as it is, without asking the registry', async () => {
  process.env.FLUJO_FLEET_IMAGE = 'flujo-fleet-test:local';
  const calls = fake([]);
  expect(await officialImage()).toBe('flujo-fleet-test:local');
  expect(calls).toEqual([]);
});

test('versions are read from image tags and put in order', () => {
  expect(imageVersion(`ghcr.io/mario-andreschak/flujo:3.50.4@${DIGEST}`)).toBe('3.50.4');
  expect(imageVersion('ghcr.io/mario-andreschak/flujo:3.50.4')).toBe('3.50.4');
  expect(imageVersion('flujo-fleet-test:local')).toBeUndefined();
  expect(compareVersions('3.50.3', '3.50.4')).toBeLessThan(0);
  expect(compareVersions('3.51.0', '3.50.9')).toBeGreaterThan(0);
  expect(compareVersions('3.9.0', '3.10.0')).toBeLessThan(0);
  expect(compareVersions('3.50.4', '3.50.4')).toBe(0);
  expect(compareVersions('1.0.0-beta.2', '1.0.0-beta.10')).toBeLessThan(0);
  expect(compareVersions('1.0.0-rc.1', '1.0.0-beta.3')).toBeGreaterThan(0);
  expect(compareVersions('1.0.0', '1.0.0-rc.1')).toBeGreaterThan(0);
  expect(compareVersions('1.0.0-beta.1+build.7', '1.0.0-beta.1')).toBe(0);
});
