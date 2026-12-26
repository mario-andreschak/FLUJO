import { NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetAddressKind } from '@/backend/services/fleet/addressKinds';
import { networkAddresses } from '@/backend/services/fleet/listener';
import { localOrigin } from '@/backend/services/fleet/localOrigin';
import { isSignInSetUp } from '@/backend/services/security/ownerStartup';
import type { WayIn } from '@/shared/types/phones';
import { getExposureMode } from '@/utils/http/exposureMode';
import { getInstallMode } from '@/utils/paths';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { refusedForPhones } from '../_shared';

export const runtime = 'nodejs';

/** A container knows only its own inner addresses, which no phone reaches. */
const homeAddresses = (): string[] => getInstallMode() === 'container' ? [] : networkAddresses(Number(new URL(localOrigin()).port));

/** Only somebody who is there already has seen that the address of their page leads here. */
function addressesFrom(page: string | null): WayIn['addresses'] {
  const home = homeAddresses();
  const own = page && URL.canParse(page) ? new URL(page).origin : undefined;
  const kind = own && fleetAddressKind(own);
  const isSecure = own?.startsWith('https:') === true && kind !== 'loopback';
  return [
    ...(own && isSecure ? [{ address: own, isSecure }] : []),
    ...[...new Set([...(own && !isSecure && kind === 'network' ? [own] : []), ...home])].map((address) => ({ address, isSecure: false })),
  ];
}

/** Where a phone opens this FLUJO: in the home network, or at the secure address the page that asks was opened at. */
async function GET_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const refused = refusedForPhones(request);
  if (refused) return refused;
  const isOpen = getExposureMode() !== 'localhost' && await isSignInSetUp();
  return NextResponse.json<WayIn>({ isOpen, addresses: isOpen ? addressesFrom(new URL(request.url).searchParams.get('page')) : [] });
}

export const GET = withWorkspaceRoute(GET_handler);
