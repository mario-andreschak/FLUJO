import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { assertFillable, claimDataDir, fillDataDir, readNote, seedRequest, startStandIns, writeNote } from './flujo-drive-seed.mjs';

function folder(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'flujo-seed-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('makes an empty or missing folder its own, and a folder with anything in it never', (t) => {
  const dir = folder(t);
  claimDataDir(path.join(dir, 'new'));
  assert.doesNotThrow(() => assertFillable(path.join(dir, 'new')));

  const lived = path.join(dir, 'lived-in');
  claimDataDir(lived);
  rmSync(path.join(lived, 'flujo-drive.json'));
  writeFileSync(path.join(lived, 'workspaces.json'), '{}');
  claimDataDir(lived);
  assert.deepEqual(readdirSync(lived), ['workspaces.json']);
  assert.throws(() => assertFillable(lived), /not made by flujo-drive/);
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

test('the documentation fixture names the chats the pictures show and leaves no work running', async (t) => {
  const dir = folder(t);
  claimDataDir(dir);
  const seeded = await fillDataDir(dir, {
    fixture: 'documentation', seed: 27, today: '2026-12-27', standIns: 'http://127.0.0.1:9',
  }, { ...process.env, FLUJO_DATA_DIR: dir }, () => {});
  assert.deepEqual(Object.keys(seeded.chats).slice(0, 2), ['finishedChat', 'waitingChat']);
  assert.ok(Object.values(seeded.chats).every((id) => typeof id === 'string'));
  assert.deepEqual(seeded.working, []);
});

test('never takes another program on the port of the stand-ins for them, not even FLUJO, which has a list of models too', async (t) => {
  const flujo = http.createServer((request, response) => { response.end(JSON.stringify({ object: 'list', data: [{ id: 'flow-FLUJO' }] })); });
  await new Promise((resolve) => { flujo.listen(0, '127.0.0.1', resolve); });
  t.after(() => flujo.close());
  const log = path.join(folder(t), 'stand-ins.log');
  await assert.rejects(startStandIns(`http://127.0.0.1:${flujo.address().port}`, log), /could not start[^]*EADDRINUSE/);
  assert.ok(existsSync(log));
});

test('reads the size, the number and the day, and says what is wrong with them', () => {
  assert.deepEqual(seedRequest({}, new Date('2026-12-24T23:59:00Z')), { size: 'little', seed: 1, today: '2026-12-24' });
  assert.deepEqual(seedRequest({ size: 'huge', seed: '42', today: '2026-02-01' }), { size: 'huge', seed: 42, today: '2026-02-01' });
  assert.deepEqual(seedRequest({ fixture: 'documentation', seed: '27', today: '2026-12-27' }), {
    fixture: 'documentation', seed: 27, today: '2026-12-27',
  });
  assert.throws(() => seedRequest({ fixture: 'sales-demo' }), /--fixture must be documentation/);
  assert.throws(() => seedRequest({ size: 'enormous' }), /--size must be little, much, huge/);
  assert.throws(() => seedRequest({ seed: 'x' }), /whole number/);
  assert.throws(() => seedRequest({ today: 'yesterday' }), /2026-12-23/);
});
