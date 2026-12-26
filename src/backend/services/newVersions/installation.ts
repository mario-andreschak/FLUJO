import { createHash } from 'node:crypto';
import path from 'node:path';
import packageJson from '../../../../package.json';
import { versionsFolder, type Version } from '../../../../bin/versions.mjs';
import { isHostedCustomer } from '@/backend/services/security/hostedCustomer';
import { theStart } from '@/backend/services/theStart';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import type { InstallationKind } from '@/shared/types/newVersions';
import { getAppDir, getDataDir, getInstallMode } from '@/utils/paths';

export function installationKind(): InstallationKind {
  const mode = getInstallMode();
  if (mode === 'desktop' || mode === 'container') return mode;
  const by = process.env.FLUJO_INSTALLED_BY;
  return by === 'npx' || by === 'setup' || by === 'git' ? by : mode;
}

/** The person's own Git copy, also while a version beside it runs. */
export const gitCopy = () => process.env.FLUJO_GIT_COPY ?? getAppDir();

/** Where a FLUJO lies in the versions folder; the installed one lies elsewhere. */
export function placeOf(root: string): string | undefined {
  const place = path.relative(versionsFolder(getDataDir()), root);
  return place.startsWith('..') || path.isAbsolute(place) ? undefined : place;
}

/** The FLUJO that runs now. */
export function runningVersion(): Version {
  const place = placeOf(getAppDir());
  return { version: packageJson.version, ...(place ? { place } : {}) };
}

/** Another one after every change of version, also between two builds of the same number. */
export function runningBuild(): string {
  const { version, place } = runningVersion();
  return `${version} ${place ?? installedBuild()}`.trim();
}

/** What a page belongs to. After a start of another version, with another folder for the data or without something chosen, it is an old one. */
export const pageBuild = (): string => {
  const { leftOut } = theStart();
  return `${runningBuild()} ${createHash('sha256').update(JSON.stringify([getDataDir(), leftOut])).digest('base64url').slice(0, 12)}`;
};

/** The launcher starts FLUJO again when it is asked to, as the version chosen by then (bin/keeper.mjs). */
export const isKeptByLauncher = () => process.env.FLUJO_KEPT === '1' && typeof process.send === 'function';

/** The desktop app and the launcher in a container start a FLUJO that ended by itself again too, though never another version. */
export const canStartAgain = () => isKeptByLauncher() || (['desktop', 'container'].includes(installationKind()) && typeof process.send === 'function');

export const installedBuild = () => process.env.FLUJO_INSTALLED_BUILD ?? '';

/**
 * Whether FLUJO looks for newer versions at all. The desktop app does that itself, the machines of a host are renewed by
 * the host, and NO_UPDATE_NOTIFIER is how people tell every npm program to stay quiet.
 */
export const mayLook = () => installationKind() !== 'desktop' && !isWorkerMode()
  && !isHostedCustomer() && !process.env.NO_UPDATE_NOTIFIER;

/** Windows PowerShell 5.1 knows `;` between two commands, but not `&&`. */
const RENEW_BY_HAND: Record<InstallationKind, string | undefined> = {
  npm: 'npm install -g flujo-ai@latest',
  npx: 'npx flujo-ai@latest',
  setup: 'irm https://raw.githubusercontent.com/mario-andreschak/FLUJO/main/scripts/install.ps1 | iex',
  git: 'git pull --ff-only; npm ci; npm run build',
  container: 'git pull --ff-only; docker compose up --build --detach',
  desktop: undefined,
};

/** What a person types to renew FLUJO. An image that was built on their computer names no published revision. */
export const renewByHand = (kind = installationKind()) => (kind === 'container' && process.env.FLUJO_BUILD_REVISION
  ? 'docker compose pull; docker compose up --detach' : RENEW_BY_HAND[kind]);
