import { NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { matterViewer } from '@/app/api/needs-you/_viewer';
import { phonesView, publicKey, registerPhone } from '@/backend/services/phones';
import { isMakerAddress } from '@/backend/services/phones/maker';
import { areReaderKeys } from '@/backend/services/phones/seal';
import { personNow, phoneOwnerOf } from '@/backend/services/phones/whoHears';
import type { PhoneChoices, PhoneRegistration } from '@/shared/types/phones';
import { lineOf } from '@/shared/utils/lineOf';
import { readJsonBody } from '@/utils/http/jsonBody';
import { requestOrigin } from '@/utils/http/requestOrigin';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { refusedForPhones } from './_shared';

export const runtime = 'nodejs';

function choicesOf(value: unknown): PhoneChoices | undefined {
  const { language, sound, always, withoutName } = (value ?? {}) as Partial<PhoneChoices>;
  if (typeof language !== 'string' || language.length > 35) return undefined;
  if (typeof sound !== 'boolean' || typeof always !== 'boolean' || typeof withoutName !== 'boolean') return undefined;
  return { language, sound, always, withoutName };
}

function registrationOf(value: Record<string, unknown>): PhoneRegistration | undefined {
  const { endpoint, keys } = (value.address ?? {}) as Partial<PhoneRegistration['address']>;
  const choices = choicesOf(value.choices);
  const name = lineOf(value.name);
  if (!isMakerAddress(endpoint) || !areReaderKeys(keys) || !choices || !name) return undefined;
  return { address: { endpoint, keys }, name, choices, ...(typeof value.before === 'string' ? { before: value.before } : {}) };
}

/** The phones of this person, and with `?key=1` the key a browser needs to let this FLUJO send messages. */
async function GET_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const refused = refusedForPhones(request);
  if (refused) return refused;
  const view = await phonesView(personNow());
  return NextResponse.json(new URL(request.url).searchParams.has('key') ? { ...view, publicKey: await publicKey() } : view);
}

/** Turns messages on for the phone that asks, or takes over what changed about it. */
async function PUT_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const refused = refusedForPhones(request);
  if (refused) return refused;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const registration = registrationOf(body.value);
  if (!registration) return NextResponse.json({ error: 'This is not an address messages can be sent to.' }, { status: 400 });
  const owner = await phoneOwnerOf(request, await matterViewer(request));
  if (!owner) return NextResponse.json({ error: 'Open FLUJO in the browser of the phone and sign in there.' }, { status: 403 });
  const origin = request.headers.get('origin') ?? requestOrigin(request);
  return NextResponse.json({ id: await registerPhone(registration, origin, owner) });
}

export const GET = withWorkspaceRoute(GET_handler);
export const PUT = withWorkspaceRoute(PUT_handler);
