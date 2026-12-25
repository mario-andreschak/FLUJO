import { NextResponse } from 'next/server';
import { getSandboxPort, SANDBOX_PUBLIC_URL_ENV } from '@/backend/mcpApps/sandboxServer';
import { isSignInSetUp } from '@/backend/services/security/ownerStartup';
import { createDefaultSettings } from '@/shared/config/defaultSettings';
import { StorageKey, type NetworkExposure, type NetworkSettings, type Settings } from '@/shared/types/storage';
import { getExposureMode, getHeldBackExposure, isExposureMode } from '@/utils/http/exposureMode';
import { readJsonBody } from '@/utils/http/jsonBody';
import { getInstallMode } from '@/utils/paths';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { loadItem, runInWriteChain, saveItem } from '@/utils/storage/backend';
import { DEFAULT_WORKSPACE, runWithWorkspace } from '@/utils/workspace';

// FLUJO_INSTALLATION_WIDE_ROUTE: configures the single process-wide listener.

/** The launcher reads these settings of the default workspace, whichever workspace the page shows. */
const savedSettings = () => loadItem<Settings | null>(StorageKey.SPEECH_SETTINGS, null);

async function view(network: NetworkSettings | undefined) {
  return NextResponse.json<NetworkExposure>(
    {
      active: getExposureMode(),
      chosen: network?.exposure ?? getHeldBackExposure() ?? getExposureMode(),
      acceptsAllPages: network?.allowAllMcpAppContent === true,
      isHeldBack: getHeldBackExposure() !== undefined,
      isSignInSetUp: await isSignInSetUp(),
      installMode: getInstallMode(),
      appViewPort: getSandboxPort(),
      appViewAddressSet: Boolean(process.env[SANDBOX_PUBLIC_URL_ENV]?.trim()),
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

/** Who can open this FLUJO now, and what was chosen for the next start. */
export async function GET() {
  return runWithWorkspace(DEFAULT_WORKSPACE, async () => {
    const locked = await assertUnlocked();
    return locked ?? view((await savedSettings())?.network);
  });
}

/** Saves a choice for the next start. Other computers are let in only once people have to sign in. */
export async function PATCH(request: Request) {
  return runWithWorkspace(DEFAULT_WORKSPACE, async () => {
    const locked = await assertUnlocked();
    if (locked) return locked;
    const body = await readJsonBody(request);
    if (!body.ok) return body.response;
    const { chosen, acceptsAllPages } = (body.value ?? {}) as Record<string, unknown>;
    if ((chosen !== undefined && !isExposureMode(chosen)) || (acceptsAllPages !== undefined && typeof acceptsAllPages !== 'boolean')) {
      return NextResponse.json({ error: 'chosen or acceptsAllPages is not valid.' }, { status: 400 });
    }
    if (chosen !== undefined && chosen !== 'localhost' && !await isSignInSetUp()) {
      return NextResponse.json({ error: 'Turn on sign-in first, under Settings > People.', code: 'SIGN_IN_NOT_SET_UP' }, { status: 409 });
    }
    return runInWriteChain('network-exposure', async () => {
      const settings = await savedSettings() ?? createDefaultSettings();
      const network: NetworkSettings = {
        ...settings.network,
        exposure: chosen ?? settings.network?.exposure ?? getHeldBackExposure() ?? getExposureMode(),
        ...(acceptsAllPages === undefined ? {} : { allowAllMcpAppContent: acceptsAllPages }),
      };
      await saveItem(StorageKey.SPEECH_SETTINGS, { ...settings, network });
      return view(network);
    });
  });
}
