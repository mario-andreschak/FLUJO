import memoize from 'lodash/memoize';
import { wordSearch } from '@/utils/shared/wordSearch';

export type Matcher = (text: string) => boolean;

const plain = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('ß', 'ss');

/** Tells whether a text has every word of the query in it. Accents and the order of the words do not matter. */
export function matcherOf(query: string): Matcher {
  const matches = wordSearch(plain(query));
  return (text) => matches(plain(text));
}

const HAN = /^\p{Script=Han}+$/u;

/** Chinese puts no spaces between words, so every two characters count as one. */
const pairsOf = (word: string): string[] =>
  !HAN.test(word) || word.length < 3 ? [word] : [...word.slice(1)].map((_, at) => word.slice(at, at + 2));

const wordsIn = (text: string): string[] =>
  [...new Set(plain(text).replace(/(\p{Script=Han}+)/gu, ' $1 ').split(/[^\p{L}\p{N}]+/u).filter(Boolean).flatMap(pairsOf))];

/** Words that say that something is wanted and not what. */
const SMALL_WORDS = new Set(wordsIn(`
  a an and are at be by can change choose could do does edit find for from get go have help how i in is it make me more my new no not of off on open or our
  set setting settings show so stop that the their there this to too turn use want what when where which why will with you your add delete remove
  un una unos unas y o el la los las lo de del al en es son por para con mi mis tu tus su se que como donde cuando cual quiero puedo cambiar elegir abrir buscar
  poner nuevo nueva anadir agregar quitar ajuste ajustes no mas
  ein eine einen einer eines der die das den dem des und oder ist sind im in ins am an auf aus bei mit von vom zu zum zur fur ich mir mich mein meine meinen
  mehr nicht wie wo was wann wer warum kann will mochte andern aendern einstellen einstellung einstellungen finden offnen neu neue neuer neues hinzufugen loschen machen
  le les des du et ou au aux dans sur pour par avec mon ma mes ton ta tes son sa ses je est sont que qui quoi comment quand veux peux changer choisir ouvrir
  trouver mettre nouveau nouvelle ajouter supprimer reglage reglages ne pas plus
  il gli uno di da del della e ed nel nella sul per con mio mia miei sono che come dove quando voglio posso cambiare scegliere aprire trovare mettere nuovo nuova
  aggiungere impostazione impostazioni non piu
  um uma os as do dos das no na nos nas em ao meu minha meus sou onde quando quero posso mudar alterar escolher abrir encontrar colocar novo nova adicionar
  remover configuracao configuracoes nao mais
  我 我的 的 在 哪里 怎么 如何 设置 更改 修改 改变 添加 新的 打开 关闭 不 再
`));

/** The words of a query that tell something. A query of nothing but small words is taken as it is. */
function tellingWords(query: string): string[] {
  const words = wordsIn(query);
  const telling = words.filter(word => !SMALL_WORDS.has(word));
  return telling.length ? telling : words;
}

const typosAllowed = (word: string) => word.length >= 8 ? 2 : word.length >= 4 ? 1 : 0;

/** Whether one word becomes the other with few letters added, left out, exchanged or swapped. */
function isTypoOf(word: string, known: string): boolean {
  const allowed = typosAllowed(word);
  if (!allowed || Math.abs(word.length - known.length) > allowed) return false;
  let beforeLast: number[] = [];
  let last = Array.from({ length: known.length + 1 }, (_, at) => at);
  for (let row = 1; row <= word.length; row += 1) {
    const now = [row];
    for (let at = 1; at <= known.length; at += 1) {
      const isSame = word[row - 1] === known[at - 1];
      now[at] = Math.min(last[at] + 1, now[at - 1] + 1, last[at - 1] + (isSame ? 0 : 1));
      if (row > 1 && at > 1 && word[row - 1] === known[at - 2] && word[row - 2] === known[at - 1]) now[at] = Math.min(now[at], beforeLast[at - 2] + 1);
    }
    [beforeLast, last] = [last, now];
  }
  return last[known.length] <= allowed;
}

const WHOLE = 1;
/** Below this, two words only look alike. They count when no place has the word itself. */
const ALIKE = 0.5;
/** What the beginning of a word still counts where another place has the whole word. */
const BESIDE_A_WHOLE_WORD = 0.5;

function closeness(word: string, known: string): number {
  if (word === known) return WHOLE;
  if (word.length >= 2 && known.startsWith(word)) return 0.6;
  if (known.length >= 4 && word.startsWith(known)) return ALIKE;
  if (word.length >= 5 && known.includes(word)) return 0.3;
  return isTypoOf(word, known) ? 0.3 : 0;
}

/** Tells whether a text names what the person looks for. */
export function soughtBy(query: string): Matcher {
  const wanted = tellingWords(query);
  return text => {
    const known = wordsIn(text);
    return wanted.length > 0 && wanted.every(word => known.some(one => closeness(word, one) >= ALIKE));
  };
}

/** What a place is found by. */
export interface SearchedPlace {
  title: string;
  /** What it is there for, in the language of the page. */
  about: string;
  /** What else stands in it, in the language of the page. */
  also: string;
  /** The same in every language. Only whole words count, because parts of words mean something else in another one. */
  everywhere: readonly { about: string; also: string }[];
}

const ABOUT = 3;
const TITLE = 2;
const ALSO = 1;

const findableWords = memoize(({ title, about, also, everywhere }: SearchedPlace) => {
  const here = new Map([
    ...wordsIn(also).map(word => [word, ALSO] as const),
    ...wordsIn(title).map(word => [word, TITLE] as const),
    ...wordsIn(about).map(word => [word, ABOUT] as const),
  ]);
  const whole = new Map([
    ...everywhere.flatMap(words => wordsIn(words.also)).map(word => [word, ALSO] as const),
    ...everywhere.flatMap(words => wordsIn(words.about)).map(word => [word, ABOUT] as const),
  ]);
  return { here, whole };
});
findableWords.cache = new WeakMap();

function fitOf(word: string, { here, whole }: ReturnType<typeof findableWords>): { close: number; points: number } {
  let best = { close: whole.has(word) ? WHOLE : 0, points: whole.get(word) ?? 0 };
  for (const [known, weight] of here) {
    const close = closeness(word, known);
    if (close * weight > best.points) best = { close, points: close * weight };
  }
  return best;
}

/** A place that fits less than half as well as the best one is no answer. */
const GOOD_ENOUGH = 0.5;

const triplesOf = (word: string) => new Set(Array.from({ length: word.length }, (_, at) => ` ${word} `.slice(at, at + 3)));
function likeness(left: string, right: string): number {
  const [one, other] = [triplesOf(left), triplesOf(right)];
  return 2 * [...one].filter(triple => other.has(triple)).length / (one.size + other.size);
}

const byPoints = <Item>(places: readonly { item: Item; points: number }[]) => places.toSorted((left, right) => right.points - left.points);

export interface Found<Item> {
  /** The best one first. */
  items: Item[];
  /** Nothing fits. These only look like it. */
  isNearest: boolean;
}

export function findPlaces<Item>(query: string, places: readonly { item: Item; words: SearchedPlace }[]): Found<Item> {
  const wanted = tellingWords(query);
  const known = places.map(({ item, words }) => ({ item, words: findableWords(words) }));
  const points = known.map(() => 0);
  for (const word of wanted) {
    const fits = known.map(({ words }) => fitOf(word, words));
    const closest = Math.max(...fits.map(({ close }) => close));
    const counted = fits.map(({ close, points: found }) => (
      closest >= ALIKE && close < ALIKE ? 0 : closest === WHOLE && close < WHOLE ? found * BESIDE_A_WHOLE_WORD : found
    ));
    const rarity = Math.log(1 + places.length / counted.filter(Boolean).length);
    counted.forEach((count, at) => { if (count) points[at] += count * rarity; });
  }
  const enough = Math.max(0, ...points) * GOOD_ENOUGH;
  if (enough > 0) return { items: byPoints(known.map(({ item }, at) => ({ item, points: points[at] })).filter(place => place.points >= enough)).map(({ item }) => item), isNearest: false };
  const alike = known.map(({ item, words }) => ({
    item, points: Math.max(0, ...wanted.flatMap(word => [...words.here.keys()].map(one => likeness(word, one)))),
  }));
  return { items: byPoints(alike.filter(place => place.points > 0.2)).slice(0, 3).map(({ item }) => item), isNearest: true };
}
