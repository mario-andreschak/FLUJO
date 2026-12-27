import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { PICTURES, pictureArguments } from './docs-pictures.mjs';

test('the published picture run covers every rebuilt page once', () => {
  assert.deepEqual(PICTURES.map(({ name }) => name), [
    'start', 'chat', 'ai-models', 'apps', 'agents', 'machines', 'automations', 'settings', 'usage',
  ]);
  assert.equal(new Set(PICTURES.map(({ route }) => route)).size, PICTURES.length);
  assert.equal(new Set(PICTURES.map(({ name }) => name)).size, PICTURES.length);
});

test('every picture uses one current route and the published screen folder', () => {
  for (const picture of PICTURES) {
    const args = pictureArguments(picture, 'githubpages/assets/screens');
    assert.deepEqual(args.slice(0, 2), ['shot', picture.route]);
    assert.equal(args[2], '--out');
    assert.equal(args[3], path.resolve(`githubpages/assets/screens/${picture.name}.png`));
    assert.deepEqual(args.slice(4), ['--viewport', '1600x1000']);
  }
});
