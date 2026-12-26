import type { SaveProblem } from './waitingSave';

/** How this FLUJO came onto the machine. `setup` is the Windows setup, `git` a copy of the source code. */
export type InstallationKind = 'npm' | 'npx' | 'setup' | 'git' | 'desktop' | 'container';

/** What a version changes for the people who use it, in the words of its release. */
export interface ReleaseNotes {
  version: string;
  changes: string[];
}

export interface NewestVersion {
  version: string;
  /** A Git copy: the state to renew to, and how many changes it is ahead. */
  revision?: string;
  changes?: number;
  /** Newest first, with every version in between that says something to the people who use FLUJO. */
  notes: ReleaseNotes[];
}

/** Why renewing did not work, or the version before was started again. */
export type RenewalProblem = 'offline' | 'noSpace' | 'noRights' | 'interrupted' | 'notStarted' | 'notReady';

/** What the start page, Settings and the machines show about newer versions. */
export interface VersionNews {
  currentVersion: string;
  kind: InstallationKind;
  /** This installation looks for newer versions at all. */
  looks: boolean;
  /** "Say when there is a new version" is on. */
  saysNew: boolean;
  /** The person has not said anything about these notices yet. */
  isFirst: boolean;
  /** When it looked last. Not set while only another version has looked. */
  lookedAt?: string;
  newest?: NewestVersion;
  /** The person chose "Later" for this version. */
  isLater: boolean;
  /** FLUJO can renew itself; otherwise `command` does it. */
  canRenew: boolean;
  /** Whatever started FLUJO starts it again when it is asked to. */
  canStartAgain: boolean;
  command?: string;
  /**
   * Also while the same version starts again. `isBack`: this leads to the version before, not to a newer one. `saving`: FLUJO starts again once everything is saved, and
   * `problem` says why something is not.
   */
  renewal?: { version: string; isBack: boolean } & ({ step: 'fetching' | 'restarting' } | { step: 'saving'; problem: SaveProblem });
  /** Chats at work now, which go on after a restart. */
  working: number;
  /** Chats at work now, which stop at a restart, because their person does not want them to go on by themselves. */
  stopping: number;
  /** After a start, FLUJO waits for its password before anything goes on. */
  asksPassword: boolean;
  problem?: { version: string; reason: RenewalProblem; detail: string; isBack: boolean };
  /** The version that can be started again without fetching it. */
  before?: string;
  /** Which FLUJO answers; another one after it was renewed. */
  build: string;
}

export type VersionAction = 'look' | 'renew' | 'stop' | 'later' | 'back' | 'say' | 'startAgain';
