import type { ReactNode } from 'react';

/** Something to choose in a list of the box. */
export interface Option {
  id: string;
  name: string;
  note?: string;
  icon?: ReactNode;
  /** The heading it stands under. */
  group?: string;
  /** Why it cannot be chosen now. */
  reason?: string;
  isChosen?: boolean;
  /** It fits to what was typed, which may as well be an ordinary sentence: Enter picks it only when it was marked by hand. */
  isGuess?: boolean;
  pick: () => void;
}

/** Whether every word of the search stands somewhere in one of the texts. */
export function isFound(search: string, ...texts: Array<string | undefined>): boolean {
  const all = texts.join('\n').toLocaleLowerCase();
  return search.toLocaleLowerCase().split(/\s+/).every(word => all.includes(word));
}
