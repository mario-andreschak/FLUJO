/** How the folder came to its data: it came along from the folder before, it was there already, or FLUJO began empty. */
export type HowFolder = 'taken' | 'there' | 'empty';

/** Why the data cannot lie there: no place on this computer, where it lies already, inside of it, nothing may be written, or the disk is full. */
export type WhyNotThere = 'invalid' | 'gone' | 'same' | 'inside' | 'noRights' | 'full' | 'failed';

/** What is in a folder somebody chose for the data. Beside other things the data gets a folder of its own, so `place` can be another one. */
export type LookedInto = { place: string; holdsData: boolean } | { problem: WhyNotThere };

export interface DataFolderNews {
  folder: string;
  /** Set where FLUJO is started, so it is changed there. */
  isGiven: boolean;
  /** Another one was chosen and counts from the next start on. */
  isWaiting: boolean;
  /** The folder with the data before this one. `isSaid`: the person knows. */
  before?: { folder: string; how: HowFolder; isSaid: boolean };
  /** The data is on its way there while FLUJO works. */
  moving?: { to: string; share: number };
  problem?: { to: string; why: WhyNotThere; detail?: string };
  /** FLUJO opens a folder in a window of this computer. */
  canOpen: boolean;
}
