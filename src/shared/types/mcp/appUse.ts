import type { ProblemCode } from '@/shared/problemCodes';

/** Why an app that reaches the whole computer did nothing for this person. */
export const APP_NEEDS_RIGHT = 'APP_NEEDS_RIGHT' satisfies ProblemCode;

/** What an agent reads then. It goes on without the app. */
export const needsRightText = (app: string) =>
  `The app "${app}" reaches every file on the computer it runs on. Only people who may use that computer can use it; an admin can open it for everybody here. Go on without it, and say so.`;

const NEEDS_RIGHT = /The app "([^"]+)" reaches every file on the computer it runs on\./;

/** The app a failed answer speaks of when it did nothing because of that. */
export const appThatNeedsRight = (answer: string): string | undefined => NEEDS_RIGHT.exec(answer)?.[1];

/** How an app stands towards the people of this FLUJO; nothing while only one person uses it. */
export interface AppForPeople {
  /** It reaches the whole computer, and an admin opened it for everybody here. */
  isOpen?: true;
  /** What the person who asks may do with an app that reaches the whole computer. */
  use?: 'all' | 'own-files' | 'nothing';
  /** An admin asks, who may open it and take that back. */
  mayOpen?: true;
  /** Who wanted to use it and could not. Only an admin sees that, until the answer. */
  askedBy?: string;
  /** A program somebody added: everybody in the team can use it. */
  isForTheTeam?: true;
}

/** An admin's answer about an app that reaches the whole computer. */
export type AppForPeopleAnswer = 'open' | 'close' | 'seen';
