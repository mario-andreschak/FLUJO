import { v4 as uuid } from 'uuid';

const PREFIX = 'flujo-left-behind:';

interface LeftBehind<Value> {
  place: string;
  /** Missing when the page went away before it knew who used it. */
  person?: string;
  value: Value;
}

function everything(): Array<[string, LeftBehind<unknown>]> {
  return Object.keys(window.localStorage).filter(key => key.startsWith(PREFIX)).flatMap(key => {
    try {
      return [[key, JSON.parse(window.localStorage.getItem(key)!) as LeftBehind<unknown>]];
    } catch {
      window.localStorage.removeItem(key);
      return [];
    }
  });
}

/**
 * What a page that goes away could not put into its database any more. It is written at once, so nothing cuts it off,
 * and the next page of the same person takes it. `place` says which pages that are.
 */
export function createLeftBehind<Value>(place: string) {
  const own = `${PREFIX}${uuid()}`;
  return {
    /** Replaces what this page left before. */
    keep(value: Value | undefined, person: string | undefined): void {
      try {
        if (value === undefined) window.localStorage.removeItem(own);
        else window.localStorage.setItem(own, JSON.stringify({ place, person, value } satisfies LeftBehind<Value>));
      } catch {
        return;
      }
    },
    take(person: string, isForThisPage: (value: Value) => boolean = () => true): Value[] {
      try {
        return everything().flatMap(([key, left]) => {
          const value = left.value as Value;
          if (key === own || left.place !== place || (left.person ?? person) !== person || !isForThisPage(value)) return [];
          window.localStorage.removeItem(key);
          return [value];
        });
      } catch {
        return [];
      }
    },
  };
}

/** Somebody signs in who may be another person than the one who left something here without a name. */
export function forgetWhatHasNoPerson(): void {
  try {
    for (const [key, { person }] of everything()) if (person === undefined) window.localStorage.removeItem(key);
  } catch {
    return;
  }
}
