import { NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetAddressKind } from '@/backend/services/fleet/addressKinds';
import { networkAddresses } from '@/backend/services/fleet/listener';
import { localOrigin } from '@/backend/services/fleet/localOrigin';
import { secureOriginsOf } from '@/backend/services/phones';
import { personNow } from '@/backend/services/phones/whoHears';
import { isSignInSetUp } from '@/backend/services/security/ownerStartup';
import type { WayIn } from '@/shared/types/phones';
import { getExposureMode } from '@/utils/http/exposureMode';
import { getInstallMode } from '@/utils/paths';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { refusedForPhones } from '../_shared';

export const runtime = 'nodejs';

/** A container knows only its own inner addresses, which no phone reaches. */
const homeAddresses = (): string[] => getInstallMode() === 'container' ? [] : networkAddresses(Number(new URL(localOrigin()).port));

const isAway = (address: string): boolean => fleetAddressKind(address) !== 'loopback';

/** Only somebody who is there already has seen that the address of their page leads here, and so has a phone that uses it. */
async function addressesFrom(page: string | null): Promise<WayIn['addresses']> {
  const own = page && URL.canParse(page) ? [new URL(page).origin] : [];
  const secure = [...own.filter((address) => address.startsWith('https:')), ...await secureOriginsOf(personNow())].filter(isAway);
  const home = getExposureMode() === 'localhost' ? []
    : [...own.filter((address) => !address.startsWith('https:') && fleetAddressKind(address) === 'network'), ...homeAddresses()];
  return [
    ...[...new Set(secure)].map((address) => ({ address, isSecure: true })),
    ...[...new Set(home)].map((address) => ({ address, isSecure: false })),
  ];
}

/** Where a phone opens this FLUJO: in the home network, or at the secure address the page that asks was opened at. */
async function GET_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const refused = refusedForPhones(request);
  if (refused) return refused;
  const hasSignIn = await isSignInSetUp();
  const addresses = hasSignIn ? await addressesFrom(new URL(request.url).searchParams.get('page')) : [];
  return NextResponse.json<WayIn>({ isOpen: addresses.length > 0 || (hasSignIn && getExposureMode() !== 'localhost'), addresses });
}

export const GET = withWorkspaceRoute(GET_handler);
