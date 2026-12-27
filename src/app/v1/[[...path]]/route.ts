import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { anthropicApiError, openAiApiError } from '../_errors';

type Context = { params: Promise<{ path?: string[] }> };

async function notFound_handler(_request: Request, { params }: Context): Promise<Response> {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const { path } = await params;
  return path?.[0] === 'messages'
    ? anthropicApiError(404, 'This API address was not found.', 'not_found_error')
    : openAiApiError(404, 'This API address was not found.', 'not_found');
}

const GET_handler = notFound_handler;
const POST_handler = notFound_handler;
const PUT_handler = notFound_handler;
const PATCH_handler = notFound_handler;
const DELETE_handler = notFound_handler;
const HEAD_handler = notFound_handler;
const OPTIONS_handler = notFound_handler;

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
export const PUT = withWorkspaceRoute(PUT_handler);
export const PATCH = withWorkspaceRoute(PATCH_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
export const HEAD = withWorkspaceRoute(HEAD_handler);
export const OPTIONS = withWorkspaceRoute(OPTIONS_handler);
