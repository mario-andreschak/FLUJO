import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { assertOwnDataDir, claimDataDir, fillDataDir, readNote, seedRequest, writeNote } from './flujo-drive-seed.mjs';

function folder(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'flujo-seed-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('makes an empty or missing folder its own, and a folder with anything in it never', (t) => {
  const dir = folder(t);
  claimDataDir(path.join(dir, 'new'));
  assert.doesNotThrow(() => assertOwnDataDir(path.join(dir, 'new')));

  const lived = path.join(dir, 'lived-in');
  claimDataDir(lived);
  rmSync(path.join(lived, 'flujo-drive.json'));
  writeFileSync(path.join(lived, 'workspaces.json'), '{}');
  claimDataDir(lived);
  assert.deepEqual(readdirSync(lived), ['workspaces.json']);
  assert.throws(() => assertOwnDataDir(lived), /not made by flujo-drive/);
});

test('fills neither a folder of somebody else nor one that was filled before', async (t) => {
  const dir = folder(t);
  writeFileSync(path.join(dir, 'models.json'), '[]');
  await assert.rejects(fillDataDir(dir, { size: 'little' }, process.env, () => {}), /not made by flujo-drive/);
  assert.deepEqual(readdirSync(dir), ['models.json']);

  writeNote(dir, { seeded: { size: 'much', seed: 7 } });
  await assert.rejects(fillDataDir(dir, { size: 'little' }, process.env, () => {}), /seeded before \(much, number 7\)/);
  assert.equal(readNote(dir).seeded.size, 'much');
});

test('reads the size, the number and the day, and says what is wrong with them', () => {
  assert.deepEqual(seedRequest({}, new Date('2026-12-24T23:59:00Z')), { size: 'little', seed: 1, today: '2026-12-24' });
  assert.deepEqual(seedRequest({ size: 'huge', seed: '42', today: '2026-02-01' }), { size: 'huge', seed: 42, today: '2026-02-01' });
  assert.throws(() => seedRequest({ size: 'enormous' }), /--size must be little, much, huge/);
  assert.throws(() => seedRequest({ seed: 'x' }), /whole number/);
  assert.throws(() => seedRequest({ today: 'yesterday' }), /2026-12-23/);
});
