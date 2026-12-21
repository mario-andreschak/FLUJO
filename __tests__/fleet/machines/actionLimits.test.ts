import { FLEET_PROVIDERS, FLEET_SLOWEST_START_MS, fleetActionLimitMs } from '@/shared/types/fleet';
import { adapterFor } from '@/backend/services/fleet/providers';

test('no provider starts FLUJO slower than the page is prepared to wait for', () => {
  const slower = FLEET_PROVIDERS.filter((provider) => adapterFor(provider).bootTimeoutMs > FLEET_SLOWEST_START_MS);
  expect(slower).toEqual([]);
});

test('an update gets time to download a new FLUJO image before the machine starts', () => {
  expect(fleetActionLimitMs('update', 5 * 60_000) - fleetActionLimitMs('restart', 5 * 60_000)).toBeGreaterThanOrEqual(20 * 60_000);
  expect(fleetActionLimitMs('update')).toBeGreaterThan(fleetActionLimitMs('update', 5 * 60_000));
});
