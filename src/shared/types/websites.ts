/** A page without an address of its own, such as a file opened in the browser. Browsers name it so. */
export const NAMELESS_WEBSITE = 'null';

/** A program with a page of its own names it so. The page of a browser cannot. */
export const PROGRAM_PAGE = 'file://';

export interface TurnedAwayWebsite {
  website: string;
  /** When it asked last. */
  at: number;
}

/** Which websites may use the AI and agent addresses of this FLUJO. */
export interface WebsitesAnswer {
  allowed: string[];
  /** The last ones that asked and may not, newest first. */
  turnedAway: TurnedAwayWebsite[];
  /** Everybody needs a key here, so a website that brings one is let in and the others are not. */
  needsKey: boolean;
}
