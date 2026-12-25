import { chineseWords, languageOf } from './memorySimilarity';

/** How well a word stands in a note: as it is written in the question, or in another form. */
const AS_WRITTEN = 1;
const OTHER_FORM = 0.75;

/** What an ending adds to a word in the languages of FLUJO, with the marks above letters left out. */
const ENDING = /^(?:[adeiorsty]|as|ed|em|en|er|es|et|ez|ie|is|ne|ns|on|os|rs|st|te|ing|ons|ent|ant|end|ung)$/;
const MARKS = /\p{M}/gu;
const WORDS = /\p{scx=Han}+|[\p{L}\p{N}_-]{2,}/gu;
const HAN = /\p{scx=Han}/u;

const withoutMarks = (word: string) => word.normalize('NFD').replace(MARKS, '');

function sameLetters(left: string, right: string): number {
  const end = Math.min(left.length, right.length);
  let same = 0;
  while (same < end && left[same] === right[same]) same += 1;
  return same;
}

/** "allergic" and "allergy", "comer" and "comida", "Lieferung" and "liefert". */
function isFormOf(word: string, other: string): boolean {
  const same = sameLetters(word, other);
  if (same < 3) return false;
  const longer = Math.max(word.length, other.length);
  const [restOfWord, restOfOther] = [word.slice(same), other.slice(same)];
  if (!restOfWord || !restOfOther) return longer - same <= 3;
  return same >= 4 && (same >= 5 ? same >= longer * 0.55 : ENDING.test(restOfWord) && ENDING.test(restOfOther));
}

const lowercaseContents = new WeakMap<object, { source: string; lowercase: string }>();
const wordsOfNotes = new WeakMap<object, { source: string; words: readonly string[] }>();

/** Reuse case conversion across warm searches without retaining evicted records. */
function lowercaseContent(note: { readonly content: string }): string {
  const known = lowercaseContents.get(note);
  if (known?.source === note.content) return known.lowercase;
  const lowercase = note.content.toLocaleLowerCase();
  lowercaseContents.set(note, { source: note.content, lowercase });
  return lowercase;
}

function wordsOf(note: { readonly content: string }): readonly string[] {
  const known = wordsOfNotes.get(note);
  if (known?.source === note.content) return known.words;
  const words = [...new Set(withoutMarks(lowercaseContent(note)).match(WORDS) ?? [])];
  wordsOfNotes.set(note, { source: note.content, words });
  return words;
}

/** The words of a question that say what it is about. When it has none of them, all of its words. */
export function termsOf(query = ''): string[] {
  const text = query.toLocaleLowerCase();
  const words = (text.match(WORDS) ?? [])
    .flatMap((word) => (HAN.test(word) ? chineseWords(word) : [word]))
    .filter((word) => /[\p{L}\p{N}]/u.test(word));
  const { small, negations, asking } = languageOf(words, text);
  const telling = words.filter((word) => !small.has(word) && !negations.has(word) && !asking.has(word));
  return [...new Set(telling.length > 0 ? telling : words)];
}

export interface FoundNote<Note> {
  note: Note;
  /** For each word of the question how much of it the note has. A word that is in few notes counts more. */
  hits: readonly number[];
}

/** The notes that have at least one of these words, in any of its forms. */
export function findNotes<Note extends { readonly content: string }>(
  terms: readonly string[],
  notes: readonly Note[],
): FoundNote<Note>[] {
  const plainTerms = terms.map(withoutMarks);
  const beginnings = terms.map((term) => (HAN.test(term) && term.length > 2 ? term.slice(0, 2) : undefined));
  const formsFound = new Map<string, readonly boolean[] | undefined>();
  const termsWithForm = (word: string) => {
    if (!formsFound.has(word)) {
      const found = plainTerms.map((term) => isFormOf(term, word));
      formsFound.set(word, found.includes(true) ? found : undefined);
    }
    return formsFound.get(word);
  };

  const notesWith = terms.map(() => 0);
  const found = notes.flatMap((note): FoundNote<Note>[] => {
    const content = lowercaseContent(note);
    const hits = terms.map((term, place) => (
      content.includes(term) ? AS_WRITTEN : beginnings[place] && content.includes(beginnings[place]) ? OTHER_FORM : 0
    ));
    if (hits.includes(0)) {
      for (const word of wordsOf(note)) {
        termsWithForm(word)?.forEach((isForm, place) => { if (isForm) hits[place] ||= OTHER_FORM; });
      }
    }
    hits.forEach((hit, place) => { if (hit) notesWith[place] += 1; });
    return hits.some(Boolean) ? [{ note, hits }] : [];
  });
  const rarity = notesWith.map((count) => (count ? Math.log(1 + notes.length / count) / Math.log(1 + notes.length) : 1));
  return found.map(({ note, hits }) => ({ note, hits: hits.map((hit, place) => hit * rarity[place]) }));
}
