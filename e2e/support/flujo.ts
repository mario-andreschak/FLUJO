import { rm } from 'node:fs/promises';
import type { TestType } from '@playwright/test';

type Module = typeof import('../../scripts/feature-surface-acceptance/browser-environment.mjs');
type Tests = Pick<TestType<object, object>, 'beforeAll' | 'afterAll'>;

/** Starts the finished build for the tests of one file, and ends it behind them with everything it wrote. */
export function flujoFor({ beforeAll, afterAll }: Tests) {
  let running: Awaited<ReturnType<Module['createFeatureBrowserEnvironment']>> | undefined;
  beforeAll(async () => {
    const { createFeatureBrowserEnvironment } = await import('../../scripts/feature-surface-acceptance/browser-environment.mjs');
    running = await createFeatureBrowserEnvironment({ applicationRoot: process.env.FEATURE_BROWSER_APP_DIR });
  });
  afterAll(async () => {
    if (!running) return;
    const { removeFolder } = await import('../../bin/remove-folder.mjs');
    try {
      await running.verifyServerSelection();
    } finally {
      await running.close();
      await removeFolder(running.dataDir);
    }
  });
  return {
    get baseURL() { return running!.baseURL; },
    get request() { return running!.request; },
  };
}
