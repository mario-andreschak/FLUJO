/** Upper and lower case and accents make no difference. The text stays as long as it is. */
export function plainText(text: string): string {
  return text.replace(/[^\0-\x7f]/g, sign => {
    const base = sign.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return base.length === 1 ? base : sign;
  }).toLowerCase();
}

/** The words somebody looks for. Everything between two quotation marks is one of them. */
export function searchWords(query: string): string[] {
  const words = [...plainText(query.normalize('NFC')).matchAll(/"([^"]+)"|\S+/g)]
    .map(([word, exact]) => (exact ?? word).replaceAll('\0', '').trim());
  return [...new Set(words)].filter(Boolean);
}

/** Whether all of these words stand somewhere in the text, also inside of longer words. */
export function holdsWords(text: string, words: readonly string[]): boolean {
  const searched = plainText(text.normalize('NFC'));
  return words.every(word => searched.includes(word));
}

/**
 * Says how well a name fits to what somebody has typed so far, 0 for the best: it is that, begins with it, has a word that
 * begins with it, or has it somewhere. Last comes what only `about` says. Undefined: it does not fit.
 */
export function fitTo(typed: string): (name: string, about?: string) => number | undefined {
  const search = plainText(typed.normalize('NFC')).trim();
  const words = search.split(/\s+/);
  return (name, about = '') => {
    const own = plainText(name.normalize('NFC'));
    const at = own.indexOf(search);
    if (at === 0) return own === search ? 0 : 1;
    if (at > 0 && !/[\p{L}\p{N}]/u.test(own[at - 1])) return 2;
    const others = words.filter(word => !own.includes(word));
    if (at > 0 || !others.length) return 3;
    return about && holdsWords(about, others) ? 4 : undefined;
  };
}

const SIGNS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** One or two letters stand in nearly every text, so they are only looked for in titles. In Chinese and Japanese they are words. */
export function areLookedForInText(words: readonly string[]): boolean {
  return words.some(word => Array.from(word).length > 2 || SIGNS.test(word));
}
