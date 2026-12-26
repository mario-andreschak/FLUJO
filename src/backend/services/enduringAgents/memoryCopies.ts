// Notes that say one thing in several ways. Exact copies become one note by themselves (memoryDeduplication.ts).
import { describeNotesAlike, oneSpelling } from './memoryDeduplication';
import { listNotesInUse } from './memoryKernel';
import { findNotes, termsOf, wordsIn } from './memorySearch';
import { statementOf } from './memorySimilarity';

interface Note {
  readonly id: string;
  readonly content: string;
}

/** Of the telling words of the shorter text, the part that has to stand in the other. */
const MOSTLY = 0.6;
const NOTES_BETWEEN_BREATHS = 200;

const breathe = () => new Promise<void>((resolve) => { setImmediate(resolve); });

/** How many of these words, in any of their forms, stand in the text. */
const countIn = (terms: readonly string[], content: string) =>
  findNotes(terms, [{ content }])[0]?.hits.filter(Boolean).length ?? 0;

/** The notes a new one may only repeat or change. */
export function notesAlike<Kind extends Note>(content: string, notes: readonly Kind[]): Kind[] {
  const terms = termsOf(content);
  const shared = (hits: readonly number[]) => hits.filter(Boolean).length;
  return findNotes(terms, notes)
    .filter(({ hits }) => shared(hits) > 1)
    .map(({ note, hits }) => {
      const own = termsOf(note.content);
      return { note, part: Math.max(shared(hits) / terms.length, countIn(own, content) / own.length) };
    })
    .filter(({ part }) => part >= MOSTLY)
    .sort((left, right) => right.part - left.part)
    .map(({ note }) => note);
}

const SHOWN_ALIKE = 5;

/**
 * What an agent is told instead of saving its note, when notes may say the same already. Nothing when it says that it
 * knows them, or when a note says it word for word: that one is seen again.
 */
export async function askAboutNotesAlike(personaId: string, args: Record<string, unknown>) {
  if (args.is_another_note === true || typeof args.note_id === 'string' || typeof args.content !== 'string') return undefined;
  const said = oneSpelling(args.content);
  const alike = notesAlike(args.content, await listNotesInUse(personaId));
  if (alike.length === 0 || alike.some(({ content }) => oneSpelling(content) === said)) return undefined;
  return describeNotesAlike(alike.slice(0, SHOWN_ALIKE));
}

/** Whether every number of the shorter text stands in the longer one, as often as there. */
function hasNumbersOf(longer: string, shorter: string): boolean {
  const left: string[] = longer.match(/\p{N}+/gu) ?? [];
  return (shorter.match(/\p{N}+/gu) ?? []).every((number) => {
    const place = left.indexOf(number);
    if (place >= 0) left.splice(place, 1);
    return place >= 0;
  });
}

/** Whether nothing is lost when only the longer of the two is kept. */
function saysAllOf(longer: string, shorter: string, terms: readonly string[]): boolean {
  return terms.length > 1
    && hasNumbersOf(longer, shorter)
    && countIn(terms, longer) === terms.length
    && statementOf(longer).isNegated === statementOf(shorter).isNegated;
}

/** Groups of notes that say the same; the first one says all that the others of its group say. */
export async function findCopies<Kind extends Note>(notes: readonly Kind[]): Promise<Kind[][]> {
  const longestFirst = notes.toSorted((left, right) => right.content.length - left.content.length);
  const byWord = new Map<string, Kind[]>();
  /** Forms of one word begin alike. */
  const beginningOf = (word: string) => word.normalize('NFD').slice(0, 2);
  for (const [place, note] of longestFirst.entries()) {
    if (place % NOTES_BETWEEN_BREATHS === 0) await breathe();
    for (const beginning of new Set(wordsIn(note.content).map(beginningOf))) {
      const known = byWord.get(beginning);
      if (known) known.push(note);
      else byWord.set(beginning, [note]);
    }
  }
  const groups = new Map<Kind, Kind[]>();
  const grouped = new Set<Kind>();
  for (const [place, note] of longestFirst.entries()) {
    if (place % NOTES_BETWEEN_BREATHS === 0) await breathe();
    if (groups.has(note)) continue;
    const terms = termsOf(note.content);
    const [mayHaveIt = []] = terms.map((term) => byWord.get(beginningOf(term)) ?? []).sort((left, right) => left.length - right.length);
    const longer = mayHaveIt.find((other) => other !== note && !grouped.has(other)
      && other.content.length >= note.content.length && saysAllOf(other.content, note.content, terms));
    if (!longer) continue;
    groups.set(longer, [...(groups.get(longer) ?? [longer]), note]);
    grouped.add(note);
  }
  return [...groups.values()];
}
