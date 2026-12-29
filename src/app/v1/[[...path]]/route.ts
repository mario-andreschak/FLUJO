import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { GET as getModel } from '../models/[modelId]/route';
import { anthropicApiError, compatibilityErrorResponse, openAiApiError } from '../_errors';

type Context = { params: Promise<{ path?: string[] }> };

async function notFound_handler(_request: Request, { params }: Context): Promise<Response> {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const { path } = await params;
  return path?.[0] === 'messages'
    ? anthropicApiError(404, 'This API address was not found.', 'not_found_error')
    : openAiApiError(404, 'This API address was not found.', 'not_found');
}

function withCompatibility<A extends [Request, ...unknown[]]>(
  handler: (...args: A) => Promise<Response> | Response,
): (...args: A) => Promise<Response> {
  return async (...args: A) => compatibilityErrorResponse(args[0], await handler(...args));
}

async function GET_handler(request: Request, context: Context): Promise<Response> {
  const { path } = await context.params;
  if (path?.[0] === 'models' && path.length > 1) {
    return getModel(request, { params: Promise.resolve({ modelId: path.slice(1).join('/') }) });
  }
  return notFound_handler(request, context);
}
const POST_handler = notFound_handler;
const PUT_handler = notFound_handler;
const PATCH_handler = notFound_handler;
const DELETE_handler = notFound_handler;
const HEAD_handler = notFound_handler;
const OPTIONS_handler = notFound_handler;

export const GET = withCompatibility(withWorkspaceRoute(GET_handler));
export const POST = withCompatibility(withWorkspaceRoute(POST_handler));
export const PUT = withCompatibility(withWorkspaceRoute(PUT_handler));
export const PATCH = withCompatibility(withWorkspaceRoute(PATCH_handler));
export const DELETE = withCompatibility(withWorkspaceRoute(DELETE_handler));
export const HEAD = withCompatibility(withWorkspaceRoute(HEAD_handler));
export const OPTIONS = withCompatibility(withWorkspaceRoute(OPTIONS_handler));
