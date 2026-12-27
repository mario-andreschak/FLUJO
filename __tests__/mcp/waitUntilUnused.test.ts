import {
  _resetLifecycleForTests,
  addLease,
  addPin,
  holdRuntime,
  removeLease,
  waitUntilUnused,
} from '@/backend/services/mcp/lifecycleCoordinator';

/**
 * A reconnect that must not interrupt another request on the same server waits
 * for it to finish instead of refusing at once, and still gives up after a while
 * when something holds the server for longer (a subscription pin, say).
 */
describe('waiting for other borrowers of a server', () => {
  afterEach(() => _resetLifecycleForTests());

  it('answers at once when nothing uses the server', async () => {
    await expect(waitUntilUnused('flujo', 1_000)).resolves.toBe(true);
  });

  it('waits until the other request releases its lease', async () => {
    addLease('flujo');
    const started = Date.now();
    setTimeout(() => removeLease('flujo'), 250);
    await expect(waitUntilUnused('flujo', 5_000)).resolves.toBe(true);
    expect(Date.now() - started).toBeGreaterThanOrEqual(200);
  });

  it('gives up after its time limit while the server stays pinned', async () => {
    addPin('flujo', 'resource-subscription');
    await expect(waitUntilUnused('flujo', 300)).resolves.toBe(false);
  });

  it('does not wait for a hold, such as the proxy request that reconnects', async () => {
    const release = await holdRuntime('flujo', 'mcp-proxy');
    await expect(waitUntilUnused('flujo', 300)).resolves.toBe(true);
    addLease('flujo');
    await expect(waitUntilUnused('flujo', 300)).resolves.toBe(false);
    removeLease('flujo');
    release();
  });
});
