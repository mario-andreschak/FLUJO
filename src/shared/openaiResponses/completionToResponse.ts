import { messageItem, toolCallItem } from './outputItems';
import type { ToolBindings } from './toolBindings';
import { buildResponse, usageFromChat, type ChatUsage, type ResponseContext, type ResponseObject, type ResponseOutputItem } from './wire';

export interface ChatCompletionBody {
  choices?: Array<{
    message?: {
      content?: unknown;
      tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }> | null;
    } | null;
    finish_reason?: string | null;
  }>;
  usage?: ChatUsage | null;
}

export function completionToResponse(
  body: ChatCompletionBody,
  context: ResponseContext,
  bindings: ToolBindings,
  exposeToolCalls: boolean,
): ResponseObject {
  const choice = body.choices?.[0];
  const output: ResponseOutputItem[] = [];
  const text = typeof choice?.message?.content === 'string' ? choice.message.content : '';
  if (text.length > 0) output.push(messageItem(text, 'completed'));
  if (exposeToolCalls) {
    for (const call of choice?.message?.tool_calls ?? []) {
      const name = call.function?.name;
      if (name) output.push(toolCallItem(bindings, name, call.id, call.function?.arguments ?? '', 'completed'));
    }
  }
  const usage = usageFromChat(body.usage);
  if (choice?.finish_reason === 'length') {
    return buildResponse(context, 'incomplete', output.map(markIncomplete), { usage, incompleteReason: 'max_output_tokens' });
  }
  if (choice?.finish_reason === 'error') {
    return buildResponse(context, 'failed', output, {
      usage,
      failure: { code: 'server_error', message: 'The model reported an error before it finished.' },
    });
  }
  return buildResponse(context, 'completed', output, { usage });
}

function markIncomplete(item: ResponseOutputItem): ResponseOutputItem {
  return item.type === 'message' ? { ...item, status: 'incomplete' } : item;
}
