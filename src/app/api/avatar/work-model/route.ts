import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { modelService } from '@/backend/services/model';
import { chooseAvatarWorkModel } from '@/backend/services/avatar/workModel';
import { readJsonBodyOr } from '@/utils/http/jsonBody';
import { refusal } from '@/shared/refusal';

export const runtime = 'nodejs';

async function POST_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const body = await readJsonBodyOr(request, null);
  if (typeof body?.modelId !== 'string' || !body.modelId || body.modelId.length > 256) {
    return Response.json({ error: 'Choose a saved model.' }, { status: 400 });
  }
  const model = await modelService.getModel(body.modelId);
  if (!model) return Response.json(refusal('ai-gone', 'Model no longer exists.'), { status: 404 });
  if (model.supportsTools === false) return Response.json(refusal('ai-without-tools', 'Choose a model that supports tools.'), { status: 400 });
  const test = await modelService.testModel({ modelId: model.id });
  // AIs that work in an order are asked as one, and have no answer of their own about tools.
  if (test.ok && test.tool?.ok !== false) {
    // Re-read: a concurrent edit must never inherit a different configuration's test.
    const current = await modelService.getModel(model.id);
    if (JSON.stringify(current) !== JSON.stringify(model)) {
      return Response.json(refusal('ai-connection-changed', 'The connection changed during verification. Test it again.'), { status: 409 });
    }
    await chooseAvatarWorkModel(model);
    return Response.json({ ready: true, test });
  }
  return Response.json({ ready: false, test });
}
export const POST = withWorkspaceRoute(POST_handler);
