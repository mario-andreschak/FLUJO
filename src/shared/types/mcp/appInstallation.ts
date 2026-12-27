export type InstallationStep = 'download' | 'install' | 'build' | 'start';

/** An update or an installation of an app. FLUJO does it without a page, and goes on with it after a restart. */
export interface AppInstallation {
  /** Empty when nobody has begun it: the app is saved, and its program is not here. */
  id: string;
  kind: 'update' | 'install';
  /** `waiting`: as many others are at work as the computer allows. `stopped`: a person stopped it. */
  state: 'waiting' | 'running' | 'finished' | 'failed' | 'stopped';
  step?: InstallationStep;
  /** It waits for calls of the app that still run, until a person does not want to wait. */
  isInUse?: boolean;
  /** Why it did not work, in the words of the program that failed. */
  error?: string;
  /** There is no repository at the address any more, or not everybody may read it. */
  isGone?: boolean;
  /** The folder the link names, which is not in the repository. */
  missingFolder?: string;
  /** The Git branch that holds what the person had changed. */
  keptAs?: string;
  /** The files that are there are not installed, and there are no older ones to go back to. */
  needsInstall?: boolean;
  /** Only the person has the file it is installed from. */
  needsFile?: boolean;
  /** The app never ran before. */
  isNew?: boolean;
}

export const isInstalling = ({ state }: Pick<AppInstallation, 'state'>): boolean => state === 'waiting' || state === 'running';
