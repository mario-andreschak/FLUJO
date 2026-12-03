import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { scaledHeapMegabytes, withScaledHeap, withScaledHeapEnv } from '../bin/node-heap.mjs';
import { serverNodeArgs, withDevelopmentHeap } from './launch-next.mjs';

const GB = 1024 ** 3;

test('a small computer gives most of its memory, not Node\'s 2 GB default', () => {
  assert.equal(scaledHeapMegabytes({ total: 8 * GB, constrained: 0, defaultLimit: 2 * GB }), 6144);
  assert.equal(scaledHeapMegabytes({ total: 7 * GB, constrained: 0, defaultLimit: 2 * GB }), 5376);
});

test('the heap follows a container memory limit and stops at 8 GB on large computers', () => {
  assert.equal(scaledHeapMegabytes({ total: 64 * GB, constrained: 4 * GB, defaultLimit: 2 * GB }), 3072);
  assert.equal(scaledHeapMegabytes({ total: 64 * GB, constrained: 0, defaultLimit: 4 * GB }), 8192);
});

test('the heap is never smaller than what Node would pick by itself', () => {
  assert.equal(scaledHeapMegabytes({ total: 2 * GB, constrained: 0, defaultLimit: 2 * GB }), 2048);
});

test('a heap size already set in NODE_OPTIONS wins', () => {
  assert.equal(withScaledHeap('--max-old-space-size=4096 --use-system-ca', 6144), '--max-old-space-size=4096 --use-system-ca');
  assert.equal(withScaledHeap('--use-system-ca', 6144), '--use-system-ca --max-old-space-size=6144');
  assert.equal(withScaledHeap(undefined, 6144), '--max-old-space-size=6144');
  assert.equal(withScaledHeap('--max-old-space-size 4096', 6144), '--max-old-space-size 4096');
});

test('the development launcher applies its heap only to dev', () => {
  const env = { NODE_OPTIONS: '--use-system-ca', OTHER: 'kept' };
  const dev = withDevelopmentHeap(env, ['dev', '--webpack', '-p', '4300']);
  assert.match(dev.NODE_OPTIONS, /^--use-system-ca --max-old-space-size=\d+$/);
  assert.equal(dev.OTHER, 'kept');
  assert.equal(env.NODE_OPTIONS, '--use-system-ca', 'the caller\'s environment is not changed');
  assert.equal(withDevelopmentHeap(env, ['start', '-p', '4200']), env);
  assert.equal(withDevelopmentHeap({ NODE_OPTIONS: '--max-old-space-size=4096' }, ['dev']).NODE_OPTIONS, '--max-old-space-size=4096');
});

test('the production build passes a scaled heap to Next.js workers', () => {
  const original = { NODE_OPTIONS: '--use-system-ca', OTHER: 'kept' };
  const env = withScaledHeapEnv(original, 6144);
  assert.equal(env.NODE_OPTIONS, '--use-system-ca --max-old-space-size=6144');
  assert.equal(env.OTHER, 'kept');
  assert.equal(original.NODE_OPTIONS, '--use-system-ca');
  assert.equal(withScaledHeapEnv({ NODE_OPTIONS: '--max-old-space-size=4096' }, 6144).NODE_OPTIONS, '--max-old-space-size=4096');
  const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(scripts.build, 'npm run build:mcp && node scripts/run-next-build.mjs');
  assert.match(readFileSync(new URL('./run-next-build.mjs', import.meta.url), 'utf8'), /withScaledHeapEnv/);
});

test('the server keeps async context in frames on Node 22, as Node 24 does by default (#757)', () => {
  const node22 = new Set(['--experimental-async-context-frame', '--no-experimental-async-context-frame', '--use-system-ca']);
  const node24 = new Set(['--async-context-frame', '--no-async-context-frame', '--use-system-ca']);
  assert.deepEqual(serverNodeArgs({}, node22), ['--experimental-async-context-frame']);
  assert.deepEqual(serverNodeArgs({ NODE_OPTIONS: '--use-system-ca' }, node22), ['--experimental-async-context-frame']);
  assert.deepEqual(serverNodeArgs({}, node24), [], 'Node 24 already does it and does not know the Node 22 flag');
  assert.deepEqual(serverNodeArgs({ NODE_OPTIONS: '--no-experimental-async-context-frame' }, node22), [], 'a choice in NODE_OPTIONS wins');
  const launcher = readFileSync(new URL('./launch-next.mjs', import.meta.url), 'utf8');
  const npmLauncher = readFileSync(new URL('../bin/flujo.mjs', import.meta.url), 'utf8');
  for (const source of [launcher, npmLauncher]) {
    assert.match(source, /spawn\(process\.execPath, \[\.\.\.serverNodeArgs\(instance\.env\), nextBin, \.\.\.nextArgs\]/);
  }
});
