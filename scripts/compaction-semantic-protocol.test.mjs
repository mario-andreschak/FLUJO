import assert from 'node:assert/strict';
import test from 'node:test';
import { scenario } from './compaction-semantic-protocol.mjs';

test('rotates evidence and preserves immediate temporal state through reversals', () => {
  const cases = Array.from({ length: 10 }, (_, index) => scenario(index + 1));
  assert.deepEqual(new Set(cases.map(row => row.position)), new Set(['early', 'middle', 'late']));
  assert.equal(cases[2].expected.colegioDestino, 'cedro');
  assert.equal(cases[2].expected.colegioAnterior, 'abeto');
  assert.equal(cases[9].expected.colegioAnterior, 'pino');
});
