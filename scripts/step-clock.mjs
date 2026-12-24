/**
 * Says when each step of a long check starts and how long it took, also when it failed, so its log shows which step is
 * slow and which one hangs.
 */
export function createStepClock({ log = console.log, now = () => performance.now() } = {}) {
  return async function step(name, operation) {
    log(`${name} ...`);
    const started = now();
    const took = () => `${((now() - started) / 1000).toFixed(1)} s`;
    try {
      const result = await operation();
      log(`${name}: ${took()}`);
      return result;
    } catch (error) {
      log(`${name}: failed after ${took()}`);
      throw error;
    }
  };
}
