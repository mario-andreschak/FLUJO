import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { foreignWordsInScripts } from './check-page-words.mjs';

const GERMAN = 'Deine Wörter kommen aus einer eigenen Datei.';
const CHINESE = '这种语言的文字来自它自己的文件。';
const words = {
  en: { hello: 'Your words come from a file of their own.', name: 'A name that is the same everywhere' },
  de: { hello: GERMAN, name: 'A name that is the same everywhere' },
  'zh-CN': { hello: CHINESE, name: 'A name that is the same everywhere' },
};
let build;
const script = (text) => writeFile(path.join(build, 'static/chunks/app/page.js'), text);

beforeEach(async () => {
  build = await mkdtemp(path.join(os.tmpdir(), 'page-words-'));
  await mkdir(path.join(build, 'static/chunks/app'), { recursive: true });
  await mkdir(path.join(build, 'static/words'), { recursive: true });
  for (const [language, texts] of Object.entries(words)) await writeFile(path.join(build, `static/words/${language}.json`), JSON.stringify(texts));
});
afterEach(() => rm(build, { recursive: true, force: true }));

test('a script may hold English and names', async () => {
  await script(`const rows = ["${words.en.hello}", "${words.en.name}"];`);
  assert.deepEqual(await foreignWordsInScripts(build), []);
});

test('a script with a second language is found, however it is written', async () => {
  await script(`const rows = ["${words.en.hello}", '${GERMAN.replace('ö', '\\u00f6')}', \`${CHINESE}\`];`);
  assert.deepEqual(await foreignWordsInScripts(build), [
    { file: path.join('app', 'page.js'), languages: ['de', 'zh-CN'], example: GERMAN, count: 2 },
  ]);
});

test('what stands there before the words of the page do may be in all languages', async () => {
  await script(`const rows = ["${GERMAN}"];`);
  assert.deepEqual(await foreignWordsInScripts(build, { mayStandThere: `['${GERMAN}']` }), []);
});

test('a build without the files says so', async () => {
  await rm(path.join(build, 'static/words/en.json'));
  await assert.rejects(foreignWordsInScripts(build), /Build first/);
});
