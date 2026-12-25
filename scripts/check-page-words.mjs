// A page loads the words of one language. This looks into the built scripts whether a second one came along.
//
//   node scripts/check-page-words.mjs [.next]     after `npm run build`
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SOURCE = 'src/frontend/i18n/catalogs/opening.ts';

/** Long enough that no code says it by chance, and written the same way in a script and in a file with words. */
const isSentence = (words) => words.length > (/[\u4e00-\u9fff]/.test(words) ? 8 : 24) && !/["'`\\\n]/.test(words);

const readable = (script) => script.replace(/\\u([0-9a-f]{4})/gi, (_, code) => String.fromCharCode(parseInt(code, 16)));

/** The sentences of other languages than English that a script holds, by the name of the script. */
export async function foreignWordsInScripts(build, { mayStandThere = '' } = {}) {
  const words = path.join(build, 'static/words');
  const languages = await Promise.all((await readdir(words)).map(async (file) => [
    path.parse(file).name, JSON.parse(await readFile(path.join(words, file), 'utf8')),
  ]));
  const english = languages.find(([language]) => language === 'en')?.[1];
  if (!english || languages.length < 2) throw new Error(`There are no words of several languages in ${words}. Build first.`);
  const languageOf = new Map(languages.filter(([language]) => language !== 'en').flatMap(([language, texts]) => Object.entries(texts)
    .filter(([key, text]) => text !== english[key] && isSentence(text) && !mayStandThere.includes(text))
    .map(([, text]) => [text, language])));

  const chunks = path.join(build, 'static/chunks');
  const found = [];
  for (const file of await readdir(chunks, { recursive: true })) {
    if (!file.endsWith('.js')) continue;
    const script = readable(await readFile(path.join(chunks, file), 'utf8'));
    const foreign = script.split(/["'`]/).filter((text) => languageOf.has(text));
    if (foreign.length) found.push({ file, languages: [...new Set(foreign.map((text) => languageOf.get(text)))], example: foreign[0], count: foreign.length });
  }
  return found;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const found = await foreignWordsInScripts(process.argv[2] ?? '.next', { mayStandThere: await readFile(SOURCE, 'utf8') });
  for (const { file, languages, example, count } of found) {
    console.error(`${file} holds ${count} texts in ${languages.join(', ')}, such as "${example}".`);
  }
  if (found.length) {
    console.error('A page loads the words of one language only. Take them with useI18n() and never import a catalog into a page.');
    process.exit(1);
  }
  console.log('The scripts of the pages hold no second language.');
}
