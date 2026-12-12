import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { scanEvidence, secretKindsIn } from './evidence-secret-scan.mjs';

const fake = (prefix, length = 40) => prefix + 'a1B2c3D4'.repeat(Math.ceil(length / 8)).slice(0, length);

test('finds every kind of key-shaped text and Authorization header', () => {
  assert.deepEqual(secretKindsIn(`"authorization": "Bearer [private]"`), ['Authorization header']);
  assert.deepEqual(secretKindsIn(`Authorization: Basic ${fake('', 24)}`), ['Authorization header']);
  assert.deepEqual(secretKindsIn(`token was Bearer ${fake('', 32)}`), ['bearer token']);
  assert.deepEqual(secretKindsIn(fake('sk-or-v1-')), ['OpenRouter key']);
  assert.deepEqual(secretKindsIn(fake('sk-ant-api03-')), ['Anthropic key']);
  assert.deepEqual(secretKindsIn(fake('sk-proj-')), ['OpenAI-style key']);
  assert.deepEqual(secretKindsIn(fake('AIza', 35)), ['Google key']);
});

test('leaves ordinary evidence alone', () => {
  const ordinary = JSON.stringify({
    requestSha256: 'f'.repeat(64), conversationId: '2d4ffab7-bd46-441b-9415-9faf5702a343',
    authority: { method: 'shipped owner pairing', scopes: ['openai:read'] }, note: 'Autorizo una sola escritura',
    redacted: 'Bearer [private]', task: 'ask the user for a task-specific key',
  });
  assert.deepEqual(secretKindsIn(ordinary), []);
});

test('reports the file and kind, never the text', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'evidence-scan-'));
  try {
    await mkdir(path.join(root, 'ledger'));
    await writeFile(path.join(root, 'clean.json'), '{"status":"passed"}');
    const leaked = fake('sk-or-v1-');
    await writeFile(path.join(root, 'ledger', 'rows.jsonl'), `{"note":"${leaked}"}\n`);
    const findings = await scanEvidence(root, [path.join(root, 'clean.json'), path.join(root, 'ledger')]);
    assert.deepEqual(findings, [{ file: path.join('ledger', 'rows.jsonl'), kind: 'OpenRouter key' }]);
    assert.ok(!JSON.stringify(findings).includes(leaked));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
