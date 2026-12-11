#!/usr/bin/env node
// FLUJO's own model-facing text only grows with a visible ceiling change (#1701).
//   npm run check:harness-size            fails when a text grew past or shrank below its ceiling
//   npm run check:harness-size -- --write lowers the ceilings in scripts/harness-size.json to what is measured
// The measuring lives in __tests__/architecture/harnessSize.test.ts, which CI runs on every pull request.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const write = process.argv.includes('--write');
const result = spawnSync(process.execPath, [path.join(root, 'scripts', 'run-local-jest.cjs'), '--selectProjects', 'node',
  '--runTestsByPath', '__tests__/architecture/harnessSize.test.ts'], {
  cwd: root, stdio: 'inherit', env: { ...process.env, ...(write ? { HARNESS_SIZE_WRITE: '1' } : {}) },
});
process.exitCode = result.status ?? 1;
