import { NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { loadUltrateamSettings, saveUltrateamSettings } from '@/backend/services/ultrateam';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { readJsonBody } from '@/utils/http/jsonBody';
import { HOSTED_CUSTOMER_REFUSED, hostedCustomerOutsideWorkersRefusal } from '@/backend/services/security/hostedCustomer';

export const runtime = 'nodejs';

/** Whether Ultrateams may have outside members (Claude Code or Codex with full access to this computer, #1706). */
async function GET_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  return NextResponse.json(await loadUltrateamSettings());
}

/** `{"outsideAllowed": true, "outsideFolder": "C:/work/team"}`; off by default. */
async function PUT_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const { outsideAllowed, outsideFolder } = body.value ?? {};
  if (typeof outsideAllowed !== 'boolean' || (outsideFolder !== undefined && typeof outsideFolder !== 'string')) {
    return NextResponse.json({ error: 'Send JSON with "outsideAllowed" (true or false) and an optional "outsideFolder".' }, { status: 400 });
  }
  const refusal = outsideAllowed ? hostedCustomerOutsideWorkersRefusal() : undefined;
  if (refusal) return NextResponse.json({ error: refusal, code: HOSTED_CUSTOMER_REFUSED }, { status: 403 });
  return NextResponse.json(await saveUltrateamSettings({ outsideAllowed, ...(outsideFolder ? { outsideFolder } : {}) }));
}

export const GET = withWorkspaceRoute(GET_handler);
export const PUT = withWorkspaceRoute(PUT_handler);
