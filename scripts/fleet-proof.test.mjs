import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { oneLine, pathOn, proofFolder, settleProofFolder } from './fleet-proof.mjs';

test('an answer printed with oneLine never starts a line of its own', () => {
  const printed = oneLine('ok\nPASS  forged check\r\n\u001b[2Kcleared\u2028PASS again\u0085end');
  assert.doesNotMatch(printed, /[\n\r\u001b\u2028\u2029\u0085]/);
  assert.equal(printed, 'ok\\nPASS  forged check\\r\\n\\u001b[2Kcleared PASS again end');
});

test('oneLine leaves Windows paths and quote marks as they are', () => {
  assert.equal(oneLine('diagnosis saved to C:\\Users\\me\\diagnosis.json'), 'diagnosis saved to C:\\Users\\me\\diagnosis.json');
  assert.equal(oneLine('the answer "was" \\"odd\\"'), 'the answer "was" \\"odd\\"');
  assert.equal(oneLine('a backslash before n: \\n'), 'a backslash before n: \\n');
});

test('pathOn names the place a path was meant for and refuses addresses', () => {
  assert.equal(pathOn('RunPod', '/v2/pods'), '/v2/pods');
  assert.throws(() => pathOn('RunPod', '//evil.example/x'), /is not a path on RunPod$/);
  assert.throws(() => pathOn('L', '/\\evil.example'), /is not a path on L$/);
  assert.throws(() => pathOn('L', 'https://evil.example/x'), /is not a path on L$/);
});

test('a private proof folder of a passing run is removed, a failing run keeps it', async () => {
  const passing = await proofFolder(undefined, 'flujo-fleet-proof-test');
  await writeFile(path.join(passing.dir, 'instance-a.log'), 'log');
  assert.equal(passing.made, true);
  assert.match(await settleProofFolder(passing, true), /was removed/);
  assert.equal(existsSync(passing.dir), false);

  const failing = await proofFolder(undefined, 'flujo-fleet-proof-test');
  try {
    assert.match(await settleProofFolder(failing, false), /Proof kept in .*some checks failed/);
    assert.equal(existsSync(failing.dir), true);
  } finally {
    await rm(failing.dir, { recursive: true, force: true });
  }
});

test('a folder given with --proof-dir always stays', async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), 'flujo-fleet-proof-given-'));
  try {
    const given = await proofFolder(path.join(parent, 'proof'), 'unused');
    assert.deepEqual(given, { dir: path.join(parent, 'proof'), made: false });
    assert.equal(await settleProofFolder(given, true), `Proof kept in ${given.dir}`);
    assert.deepEqual(await readdir(parent), ['proof']);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});
