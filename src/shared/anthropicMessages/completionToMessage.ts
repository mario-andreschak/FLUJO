import type { ToolBindings } from '../openaiResponses/toolBindings';
import { StopSequences } from './stopSequences';
import { newMessageId, stopReason, toolInput, toolUseName, usageFromChat, type ChatUsage, type MessageContentBlock, type MessageObject } from './wire';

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
  stopSequences: readonly string[] = [],
): MessageObject {
  const choice = body.choices?.[0];
  const content: MessageContentBlock[] = [];
  const stop = new StopSequences(stopSequences);
  const text = stop.push(typeof choice?.message?.content === 'string' ? choice.message.content : '') + stop.rest();
  if (text.length > 0) content.push({ type: 'text', text });
  for (const call of stop.reached === null ? choice?.message?.tool_calls ?? [] : []) {
    const name = call.function?.name;
    if (!name) continue;
    content.push({
      type: 'tool_use',
      id: call.id || newMessageId('toolu'),
      ...toolUseName(bindings.resolve(name)),
      input: toolInput(call.function?.arguments),
    });
  }
  return {
    id: newMessageId('msg'),
    type: 'message',
    role: 'assistant',
    model,
    content,
    stop_reason: stop.reached !== null ? 'stop_sequence' : stopReason(choice?.finish_reason, content.some(block => block.type === 'tool_use')),
    stop_sequence: stop.reached,
    usage: usageFromChat(body.usage),
  };
}
