import { spawn } from 'node:child_process';
import process from 'node:process';
import { withScaledHeapEnv } from '../bin/node-heap.mjs';

const child = spawn(process.execPath, [
  '--require',
  './scripts/exclude-workspaces-from-next-glob.cjs',
  'node_modules/next/dist/bin/next',
  'build',
  '--webpack',
], {
  env: withScaledHeapEnv(),
  stdio: 'inherit',
  windowsHide: true,
});

child.once('error', (error) => {
  console.error(error);
  process.exitCode = 1;
});

child.once('exit', (code) => {
  process.exitCode = code ?? 1;
});