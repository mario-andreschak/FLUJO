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

/** Forms of one word have at least this many letters in common at their beginning. */
const SAME_BEGINNING = 3;

/** "allergic" and "allergy", "comer" and "comida", "Lieferung" and "liefert". */
function isFormOf(word: string, other: string): boolean {
  const same = sameLetters(word, other);
  if (same < SAME_BEGINNING) return false;
  const longer = Math.max(word.length, other.length);
  const [restOfWord, restOfOther] = [word.slice(same), other.slice(same)];
  if (!restOfWord || !restOfOther) return longer - same <= 3;
  return same >= 4 && (same >= 5 ? same >= longer * 0.55 : ENDING.test(restOfWord) && ENDING.test(restOfOther));
}

interface ReadNote {
  source: string;
  lowercase: string;
  /** Without marks, each once. Worked out only when a question has other forms of them. */
  words?: readonly string[];
}

const readNotes = new WeakMap<object, ReadNote>();

/** A note is read once, as long as it is in memory and says the same. */
function readNote(note: { readonly content: string }): ReadNote {
  const known = readNotes.get(note);
  if (known?.source === note.content) return known;
  const read = { source: note.content, lowercase: note.content.toLocaleLowerCase() };
  readNotes.set(note, read);
  return read;
}

const wordsOf = (note: ReadNote) => note.words ??= [...new Set(withoutMarks(note.lowercase).match(WORDS) ?? [])];

export const wordsIn = (text: string): string[] => (text.toLocaleLowerCase().match(WORDS) ?? [])
  .flatMap((word) => (HAN.test(word) ? chineseWords(word) : [word]))
  .filter((word) => /[\p{L}\p{N}]/u.test(word));

/** The words of a question that say what it is about. When it has none of them, all of its words. */
export function termsOf(query = ''): string[] {
  const text = query.toLocaleLowerCase();
  const words = wordsIn(query);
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
  const formBeginnings = plainTerms.map((term) => term.slice(0, SAME_BEGINNING));
  const notesWith = terms.map(() => 0);
  const found: FoundNote<Note>[] = [];
  for (const note of notes) {
    const read = readNote(note);
    let hits: number[] | undefined;
    let missing = 0;
    for (let place = 0; place < terms.length; place += 1) {
      const beginning = beginnings[place];
      const hit = read.lowercase.includes(terms[place]) ? AS_WRITTEN
        : beginning && read.lowercase.includes(beginning) ? OTHER_FORM : 0;
      if (hit) (hits ??= terms.map(() => 0))[place] = hit;
      else missing += 1;
    }
    if (missing > 0) {
      for (const word of wordsOf(read)) {
        for (let place = 0; place < terms.length; place += 1) {
          if (!word.startsWith(formBeginnings[place]) || !isFormOf(plainTerms[place], word)) continue;
          (hits ??= terms.map(() => 0))[place] ||= OTHER_FORM;
        }
      }
    }
    if (!hits) continue;
    hits.forEach((hit, place) => { if (hit) notesWith[place] += 1; });
    found.push({ note, hits });
  }
  const rarity = notesWith.map((count) => (count ? Math.log(1 + notes.length / count) / Math.log(1 + notes.length) : 1));
  return found.map(({ note, hits }) => ({ note, hits: hits.map((hit, place) => hit * rarity[place]) }));
}
