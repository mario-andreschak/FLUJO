'use strict';

/**
 * Which agy a test may start.
 * - `local`: only the checked copy named by FLUJO_TEST_AGY, copied into the run's own folders.
 * - `ci`: Google's newest release, installed the way FLUJO installs it, on a GitHub-hosted
 *   runner that is thrown away after the run.
 * - `skip`: anything else. `CI=1` alone never counts: people set it on their own computer,
 *   where installing or updating agy would change the agy they use themselves.
 */
function agyTestMode(env = process.env) {
  if (env.FLUJO_TEST_AGY) return 'local';
  if (env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted') return 'ci';
  return 'skip';
}

const AGY_TEST_SKIP_REASON = 'needs a checked agy: set FLUJO_TEST_AGY (docs/features/models/antigravity-runtime.md)';

module.exports = { agyTestMode, AGY_TEST_SKIP_REASON };
