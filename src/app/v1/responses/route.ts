import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { traceMark, traceSpan, withTurnTrace } from '@/backend/execution/flow/turnTrace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { acquireChatIngressWhenAvailable, isChatIngressError, type ChatIngressPermit } from '@/utils/http/chatIngress';
import { handleResponsesRequest, responsesCorsHeaders } from './responsesService';
import { compatibilityErrorResponse } from '../_errors';

async function OPTIONS_handler(request: NextRequest) {
  return new NextResponse(null, {
    status: 204,
    headers: { ...responsesCorsHeaders, 'Access-Control-Max-Age': '86400' },
  });
}

async function POST_handler(request: NextRequest, ingress: ChatIngressPermit) {
  traceMark('route.handler');
  const _lock = await traceSpan('route.unlock', () => assertUnlocked({ openai: true }));
  if (_lock) return _lock;
  return handleResponsesRequest(request, ingress);
}

function withChatIngress(handler: (request: NextRequest, ingress: ChatIngressPermit) => Promise<Response>) {
  const inWorkspace = withWorkspaceRoute(handler);
  return (request: NextRequest): Promise<Response> => withTurnTrace('responses', async () => {
    let ingress: ChatIngressPermit;
    try {
      ingress = await acquireChatIngressWhenAvailable(request);
      traceMark('route.admitted');
    } catch (error) {
      if (!isChatIngressError(error)) throw error;
      return NextResponse.json({ error: { message: error.message,
        type: error.status === 429 ? 'rate_limit_error' : error.status === 503 ? 'api_error' : 'invalid_request_error',
        code: error.code, param: null,
      } }, { status: error.status,
        headers: { ...responsesCorsHeaders, ...(error.status === 429 || error.status === 503 ? { 'Retry-After': '5' } : {}) },
      });
    }
    try { return await inWorkspace(request, ingress).then(response => compatibilityErrorResponse(request, response)); }
    finally { ingress.release(); }
  });
}

export const POST = withChatIngress(POST_handler);
export const OPTIONS = withChatIngress(OPTIONS_handler);
