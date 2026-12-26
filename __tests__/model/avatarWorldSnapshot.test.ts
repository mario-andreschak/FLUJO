import { getAvatarWorldSnapshot, thingsInWorld } from '@/backend/services/avatar/worldSnapshot';
import { NEAR_IN_WORLD } from '@/shared/types/avatar';
import { listInstalledPackages } from '@/backend/services/packages/installPackage';
jest.mock('@/backend/services/model', () => ({ modelService: { loadModels: async () => [] } }));
jest.mock('@/backend/services/avatar/workModel', () => ({ readAvatarWorkModel: async () => null }));
jest.mock('@/backend/services/flow', () => ({ flowService: { listFlows: async () => ({ success: true, flows: [
  { id: 'authored', name: 'Researcher' },
  { id: 'owned', name: 'Resident core', personaOwnership: { personaId: 'resident', kind: 'core' } },
] }) } }));
jest.mock('@/backend/services/mcp', () => ({ mcpService: { loadServerConfigs: async () => [] } }));
jest.mock('@/backend/services/scheduler', () => ({ getSchedulerService: () => ({ list: async () => [] }) }));
jest.mock('@/backend/services/enduringAgents/personaSummary', () => ({ MAX_PERSONA_SUMMARY_PAGE_SIZE: 100, listPersonaSummaries: async () => ({ hasMore: false, nextCursor: null, total: 2, items: [
  { id: 'resident', name: 'Resident', status: 'paused', capabilities: { talk: true } },
  { id: 'unavailable', name: 'Unavailable', status: 'needs-attention', capabilities: { talk: false } },
] }) }));
jest.mock('@/backend/services/meetings/store', () => ({ listMeetingSummaries: async () => [] }));
jest.mock('@/backend/services/runResources', () => ({ listAllRunResources: async () => [] }));
jest.mock('@/backend/services/packages/installPackage', () => ({ listInstalledPackages: jest.fn(async () => []) }));
beforeEach(() => { jest.mocked(listInstalledPackages).mockReset().mockResolvedValue([]); });
it('keeps Persona-owned Flow inspection separate from Persona runtime authority', async () => {
  const world = await getAvatarWorldSnapshot();
  expect(world.objects.find(object => object.id === 'authored')).toMatchObject({ canTalk: true });
  expect(world.objects.find(object => object.id === 'owned')).toMatchObject({ canTalk: false, href: '/flows?flow=owned' });
  expect(world.objects.find(object => object.id === 'resident')).toMatchObject({ kind: 'persona', canTalk: true });
  expect(world.objects.find(object => object.id === 'unavailable')).toMatchObject({ canTalk: false });
});
it('counts thousands of things, names those that stand near and has all of them at their place', async () => {
  jest.mocked(listInstalledPackages).mockResolvedValue(Array.from({ length: 2_000 }, (_, i) => ({
    packageName: `package-${i}`, version: '1.2.3', apps: [], notHere: [], installedAt: '2026-10-02T00:00:00Z',
    entityCounts: { flows: 1, models: 0, servers: 0, plannedExecutions: 0 },
  })));
  const world = await getAvatarWorldSnapshot();
  expect(world.counts).toMatchObject({ package: 2_000, flow: 2, persona: 2, meeting: 0 });
  expect(world.objects).toHaveLength(NEAR_IN_WORLD);
  expect(new Set(world.objects.map(({ kind }) => kind))).toEqual(new Set(['package', 'flow', 'persona']));
  expect(world.objects.find(({ kind }) => kind === 'package'))
    .toEqual({ id: 'package-0', name: 'package-0', kind: 'package', state: 'v1.2.3', href: '/flows?new=package' });
  expect(await thingsInWorld('package')).toHaveLength(2_000);
});
it('keeps other world entities available when the package ledger fails', async () => {
  jest.mocked(listInstalledPackages).mockRejectedValue(new Error('Ledger unavailable'));
  const world = await getAvatarWorldSnapshot();
  expect(world.unavailable).toEqual(['package']);
  expect(world.objects.find(object => object.id === 'resident')).toBeDefined();
  expect(world.objects.some(object => object.kind === 'package')).toBe(false);
});
