import { NextResponse } from 'next/server';
import { earlierFilesFolder } from '@/backend/services/earlierFiles/earlierFilesWorker';
import { openFolder } from '@/backend/services/earlierFiles/openFolder';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { withWorkspaceRoute } from '@/app/api/_workspace';

export const runtime = 'nodejs';

async function POST_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  try {
    await openFolder(earlierFilesFolder());
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json(
      { error: 'The folder could not be opened' },
      { status: 500 },
    );
  }
}

export const POST = withWorkspaceRoute(POST_handler);
