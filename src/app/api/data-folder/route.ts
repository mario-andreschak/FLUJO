import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { dataFolder, lookInto, moveTo, sayItIsKnown, stopMoving } from '@/backend/services/dataFolder';
import { openFolder } from '@/backend/services/earlierFiles/openFolder';
import { refusal, type Refusal } from '@/shared/refusal';
import type { HowFolder, WhyNotThere } from '@/shared/types/dataFolder';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';

// FLUJO_INSTALLATION_WIDE_ROUTE: the folder all workspaces lie in.

const CANNOT_LIE_THERE: Readonly<Record<WhyNotThere, Refusal>> = {
  invalid: refusal('data-folder-invalid', 'This is not the whole path of a folder.'),
  gone: refusal('data-folder-gone', 'The disk with this folder is not there now.'),
  same: refusal('data-folder-same', 'The data lies here already.'),
  inside: refusal('data-folder-inside', 'This folder lies inside the data.'),
  noRights: refusal('data-folder-noRights', 'FLUJO may not write in this folder.'),
  full: refusal('data-folder-full', 'There is not enough room on the disk of this folder.'),
  failed: refusal('data-folder-failed', 'FLUJO could not use this folder.'),
};

const refused = async (request: NextRequest) => assertLocalRequest(request) ?? await assertUnlocked();
const view = async () => NextResponse.json(await dataFolder(), { headers: { 'Cache-Control': 'no-store' } });
const isHow = (how: unknown): how is HowFolder => how === 'taken' || how === 'there' || how === 'empty';

/** Where the data lies. With `look` it says what is in another folder. */
export async function GET(request: NextRequest) {
  const no = await refused(request);
  if (no) return no;
  const other = request.nextUrl.searchParams.get('look');
  return other === null ? view() : NextResponse.json(await lookInto(other), { headers: { 'Cache-Control': 'no-store' } });
}

/** `{ folder, how }` moves on to another folder; `{ action }` opens the one in use, stops the way there, or says that the news was read. */
export async function POST(request: NextRequest) {
  const no = await refused(request);
  if (no) return no;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const { folder, how, action } = (body.value ?? {}) as Record<string, unknown>;
  if (action === 'open') await openFolder((await dataFolder()).folder);
  else if (action === 'stop') stopMoving();
  else if (action === 'known') await sayItIsKnown();
  else {
    if (typeof folder !== 'string' || !isHow(how)) return NextResponse.json({ error: 'Say the folder, and how: taken, there or empty.' }, { status: 400 });
    const problem = await moveTo(folder, how);
    if (problem) return NextResponse.json(CANNOT_LIE_THERE[problem], { status: 409 });
  }
  return view();
}
