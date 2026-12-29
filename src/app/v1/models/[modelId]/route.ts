import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { GET as listModels } from '../route';
import { compatibilityErrorResponse, openAiApiError } from '../../_errors';

type Context = { params: Promise<{ modelId: string }> };

async function GET_handler(request: Request, { params }: Context): Promise<Response> {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const listed = await listModels(request);
  if (!listed.ok) return listed;
  const body = await listed.json() as { data?: Array<{ id: string; object: string }> };
  const { modelId } = await params;
  const model = body.data?.find(item => item.id === modelId);
  return model ? Response.json(model)
    : openAiApiError(404, `The model '${modelId}' does not exist.`, 'model_not_found', 'model');
}

const GET_workspaceRoute = withWorkspaceRoute(GET_handler);
export async function GET(request: Request, context: Context): Promise<Response> {
  return compatibilityErrorResponse(request, await GET_workspaceRoute(request, context));
}
