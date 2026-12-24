import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { avatarVoiceAvailable } from '@/backend/services/avatar/voice';
import { chooseAvatarVoice, readAvatarVoiceChoice } from '@/backend/services/avatar/voiceConnection';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { readJsonBodyOr } from '@/utils/http/jsonBody';

export const runtime = 'nodejs';

async function GET_handler() {
  const locked = await assertUnlocked(); if (locked) return locked;
  return Response.json({ available: await avatarVoiceAvailable(), choice: await readAvatarVoiceChoice(),
    transport: 'native-endpointed', provider: 'openrouter', sampleRateQualification: 'assumed' }, { headers: { 'Cache-Control': 'no-store' } });
}

/** Choose the saved OpenRouter connection the voice uses. */
async function PUT_handler(request: Request) {
  const locked = await assertUnlocked(); if (locked) return locked;
  const rejected = assertLocalRequest(request); if (rejected) return rejected;
  const body = await readJsonBodyOr(request, null);
  if (typeof body?.modelId !== 'string' || !await chooseAvatarVoice(body.modelId)) {
    return Response.json({ error: 'Choose a saved OpenRouter model.' }, { status: 400 });
  }
  return Response.json({ choice: await readAvatarVoiceChoice() });
}

export const GET = withWorkspaceRoute(GET_handler);
export const PUT = withWorkspaceRoute(PUT_handler);
