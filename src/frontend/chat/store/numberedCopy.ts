import type { Asking, AskOptions } from './asking';

export interface NumberedCopyOptions<Word, Answer> extends AskOptions {
  asking: Asking;
  /** Asks for the whole copy. */
  request: () => Promise<Answer>;
  /** Puts the answer in place of what was there and returns its number. */
  install: (answer: Answer) => number;
  apply: (word: Word) => void;
  /** The number changed. */
  onMoved: () => void;
  /** The asking ended with an error. */
  onFailed: (error: unknown) => void;
}

/**
 * A copy of something the server has, kept up to date by words that carry numbers. The list, the open matters and
 * every opened chat are such copies, and this is the only way the server's word gets into them:
 * - a word that was seen before is left out;
 * - a word that follows is applied;
 * - when something is missing in between, the copy is read again. Words that arrive meanwhile are kept and applied
 *   behind it;
 * - when the server said a final no, it is read again only once the server has something new about it.
 */
export function createNumberedCopy<Word, Answer>(options: NumberedCopyOptions<Word, Answer>) {
  let position: number | undefined;
  /** Set after a final no: the number the server has named since, if it did. */
  let refused: { at?: number } | undefined;
  let resets = 0;
  let askedAfterResets = 0;
  let installedResets = 0;
  let reads = 0;
  let gapsInARow = 0;
  let loading: Promise<void> | undefined;
  let again: Promise<void> | undefined;
  let held: Array<() => void> = [];

  const request = () => {
    held = [];
    askedAfterResets = resets;
    return options.request();
  };

  const read = async (): Promise<void> => {
    if (gapsInARow > 1) await options.asking.pause(gapsInARow - 2);
    for (;;) {
      try {
        const answer = await options.asking.until(request, options);
        if (askedAfterResets !== resets) continue;
        reads += 1;
        position = options.install(answer);
        installedResets = resets;
        refused = undefined;
        break;
      } catch (error) {
        if (askedAfterResets !== resets) continue;
        loading = undefined;
        refused = {};
        options.onFailed(error);
        return;
      }
    }
    loading = undefined;
    const words = held;
    held = [];
    for (const takeWord of words) takeWord();
    options.onMoved();
  };

  const load = (): Promise<void> => {
    loading ??= read();
    return loading;
  };

  const refresh = (): Promise<void> => {
    if (!loading) return load();
    again ??= loading.then(() => {
      again = undefined;
      return load();
    });
    return again;
  };

  /** Whether the copy has everything up to this number. If not it is read again. */
  const hasAllUpTo = (from: number): boolean => {
    if (position !== undefined && from <= position) {
      gapsInARow = 0;
      return true;
    }
    gapsInARow += 1;
    void load();
    return false;
  };

  const take = (from: number, to: number, word: Word): void => {
    if (loading) held.push(() => take(from, to, word));
    else if ((position === undefined || to > position) && hasAllUpTo(from)) {
      options.apply(word);
      position = to;
      options.onMoved();
    }
  };

  const goesOnFrom = (number: number): void => {
    if (loading) held.push(() => goesOnFrom(number));
    else if (refused && (refused.at ??= number) === number) return;
    else hasAllUpTo(number);
  };

  return {
    take,
    /** The words that come now go on from this number. */
    goesOnFrom,
    /** Reads the copy, or waits for the reading under way. */
    load,
    /** Reads what the server has now. The answer to a reading under way may be older, so one more follows it. */
    refresh,
    /** Waits for the reading under way, if there is one. */
    settled: async () => loading,
    /** What was read or said before does not count on: the next answer is the truth, also with a lower number. */
    reset() {
      resets += 1;
      void load();
    },
    /** The number of the copy, once it is read. */
    position: () => position,
    resets: () => resets,
    /** How often it was read. Something asked for beside it is as old as the copy it was asked for. */
    reads: () => reads,
    /** Whether the copy has what the server did at this number. `resetsBefore` is from when the server was asked. */
    hasReached: (number: number, resetsBefore: number) =>
      position !== undefined && (position >= number || installedResets > resetsBefore),
  };
}

export type NumberedCopy<Word> = ReturnType<typeof createNumberedCopy<Word, unknown>>;
