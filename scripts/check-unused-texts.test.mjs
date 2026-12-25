import assert from 'node:assert/strict';
import test from 'node:test';
import { unusedTexts } from './check-unused-texts.mjs';

const catalog = keys => ['src/frontend/i18n/catalogs/things.ts', `export default {\n${keys.map(key => `  '${key}': ['a', 'b'],`).join('\n')}\n};`];
const unused = (keys, code) => unusedTexts([catalog(keys), ['src/frontend/Things.tsx', code]]).map(entry => entry.key);

test('names a text that nothing shows', () => {
  assert.deepEqual(unused(['things.title', 'things.old'], "t('things.title')"), ['things.old']);
});

test('knows texts whose name is put together, and the one-and-many forms', () => {
  const code = "t(`things.state.${state}`); t('things.count', { count })";
  assert.deepEqual(unused(['things.state.new', 'things.count.one', 'things.count.other', 'things.old.one'], code), ['things.old.one']);
});

test('a template that could be anything shows nothing', () => {
  assert.deepEqual(unused(['things.title'], 't(`${area}.${name}`)'), ['things.title']);
});

test('one text may lead to another', () => {
  const texts = ['src/frontend/i18n/catalogs/more.ts', "export const NAME_OF = { old: 'things.title' };"];
  assert.deepEqual(unusedTexts([catalog(['things.title']), texts]), []);
});
