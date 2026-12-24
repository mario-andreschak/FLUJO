import { NextResponse } from 'next/server';
import { getSandboxPort, SANDBOX_PUBLIC_URL_ENV } from '@/backend/mcpApps/sandboxServer';
import { getExposureMode } from '@/utils/http/exposureMode';
import { getInstallMode } from '@/utils/paths';
import { assertUnlocked } from '@/utils/encryption/lockGate';

// FLUJO_INSTALLATION_WIDE_ROUTE: configures the single process-wide listener.

/** Runtime state for Settings. The persisted choice takes effect on restart. */
export async function GET() {
  const locked = await assertUnlocked();
  if (locked) return locked;
  return NextResponse.json(
    {
      active: getExposureMode(),
      installMode: getInstallMode(),
      appViewPort: getSandboxPort(),
      appViewAddressSet: Boolean(process.env[SANDBOX_PUBLIC_URL_ENV]?.trim()),
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
