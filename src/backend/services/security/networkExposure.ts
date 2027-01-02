import { after } from 'next/server';
import { disableMultiUser } from '@/backend/services/accounts/admin';
import { loadAccountsState } from '@/backend/services/accounts/store';
import { startAnew } from '@/backend/services/newVersions';
import { readRuntimeEnvironmentFile, saveRuntimeValue } from '@/backend/services/runtimeEnvironment';
import { getSandboxPort } from '@/backend/mcpApps/sandboxPort';
import { SANDBOX_PUBLIC_URL_ENV } from '@/backend/mcpApps/sandboxServer';
import { createDefaultSettings } from '@/shared/config/defaultSettings';
import { StorageKey, type ExposureMode, type NetworkExposure, type Settings } from '@/shared/types/storage';
import { EXPOSURE_MODE_ENV, getExposureMode, getHeldBackExposure } from '@/utils/http/exposureMode';
import { getInstallMode } from '@/utils/paths';
import { loadItem, runInWriteChain, saveItem } from '@/utils/storage/backend';
import { DEFAULT_WORKSPACE, runWithWorkspace } from '@/utils/workspace';
import { tellChangeEverywhere } from '@/utils/workspaceChanges';
import { isSignInSetUp } from './ownerStartup';

/** The launcher reads these settings of the default workspace, whichever workspace the page shows. */
const savedSettings = () => runWithWorkspace(DEFAULT_WORKSPACE, () => loadItem<Settings | null>(StorageKey.SPEECH_SETTINGS, null));

/** The launcher takes this one before what was chosen on a page. */
async function isGivenOutside(): Promise<boolean> {
  if (process.env.FLUJO_EXPOSURE_MODE_SOURCE !== 'runtime') return false;
  return (await readRuntimeEnvironmentFile()).configured[EXPOSURE_MODE_ENV] === undefined;
}

/** Who can open this FLUJO now, and what was chosen for the next start. */
export async function networkExposure(): Promise<NetworkExposure> {
  const network = (await savedSettings())?.network;
  const accounts = await loadAccountsState();
  return {
    active: getExposureMode(),
    chosen: network?.exposure ?? getHeldBackExposure() ?? getExposureMode(),
    acceptsAllPages: network?.allowAllMcpAppContent === true,
    isHeldBack: getHeldBackExposure() !== undefined,
    isSignInSetUp: await isSignInSetUp(),
    isOnlyPerson: accounts.mode === 'on' && accounts.accounts.users.length === 1,
    installMode: getInstallMode(),
    appViewPort: getSandboxPort(),
    appViewAddressSet: Boolean(process.env[SANDBOX_PUBLIC_URL_ENV]?.trim()),
  };
}

export async function chooseExposure({ chosen, acceptsAllPages }: { chosen?: ExposureMode; acceptsAllPages?: boolean }): Promise<void> {
  if (chosen !== undefined) await saveRuntimeValue(EXPOSURE_MODE_ENV, '');
  await runWithWorkspace(DEFAULT_WORKSPACE, () => runInWriteChain('network-exposure', async () => {
    const settings = await savedSettings() ?? createDefaultSettings();
    await saveItem(StorageKey.SPEECH_SETTINGS, {
      ...settings,
      network: {
        ...settings.network,
        exposure: chosen ?? settings.network?.exposure ?? getHeldBackExposure() ?? getExposureMode(),
        ...(acceptsAllPages === undefined ? {} : { allowAllMcpAppContent: acceptsAllPages }),
      },
    });
  }));
  tellChangeEverywhere('versions');
}

/** Saves the choice and starts FLUJO again with it, where that is needed and FLUJO can do it by itself. */
export async function chooseExposureNow(chosen: ExposureMode): Promise<void> {
  if (chosen === getExposureMode()) return chooseExposure({ chosen });
  const isStarting = await startAnew(after, async () => {
    await chooseExposure({ chosen });
    if (chosen === 'localhost') tellChangeEverywhere('closed');
  });
  if (!isStarting) await chooseExposure({ chosen });
}

export type SignInTurnedOff = 'now' | 'starting' | 'after-start' | 'given-outside';

/**
 * A FLUJO other computers can open answers nobody without a sign-in, also not the person in front of it. So it closes for them
 * with the same start, or first where somebody else has to start it.
 */
export async function turnSignInOff(actorUserId: string | null): Promise<SignInTurnedOff> {
  const isOpen = getExposureMode() !== 'localhost';
  if (isOpen && await isGivenOutside()) return 'given-outside';
  if (!isOpen) {
    if ((await networkExposure()).chosen !== 'localhost') await chooseExposure({ chosen: 'localhost' });
    await disableMultiUser(actorUserId);
    return 'now';
  }
  const isStarting = await startAnew(after, async () => {
    await chooseExposure({ chosen: 'localhost' });
    tellChangeEverywhere('closed');
    await disableMultiUser(actorUserId);
  });
  if (!isStarting) await chooseExposure({ chosen: 'localhost' });
  return isStarting ? 'starting' : 'after-start';
}
