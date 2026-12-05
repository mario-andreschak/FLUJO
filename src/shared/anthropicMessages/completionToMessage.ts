import type { ToolBindings } from '../openaiResponses/toolBindings';
import { newMessageId, stopReason, toolInput, usageFromChat, type ChatUsage, type MessageContentBlock, type MessageObject } from './wire';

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

export function completionToMessage(
  body: ChatCompletionBody,
  model: string,
  bindings: ToolBindings,
  exposeToolCalls: boolean,
): MessageObject {
  const choice = body.choices?.[0];
  const content: MessageContentBlock[] = [];
  const text = typeof choice?.message?.content === 'string' ? choice.message.content : '';
  if (text.length > 0) content.push({ type: 'text', text });
  if (exposeToolCalls) {
    for (const call of choice?.message?.tool_calls ?? []) {
      const name = call.function?.name;
      if (!name) continue;
      content.push({
        type: 'tool_use',
        id: call.id || newMessageId('toolu'),
        name: bindings.resolve(name).name,
        input: toolInput(call.function?.arguments),
      });
    }
  }
  return {
    id: newMessageId('msg'),
    type: 'message',
    role: 'assistant',
    model,
    content,
    stop_reason: stopReason(choice?.finish_reason, content.some(block => block.type === 'tool_use')),
    stop_sequence: null,
    usage: usageFromChat(body.usage),
  };
}
