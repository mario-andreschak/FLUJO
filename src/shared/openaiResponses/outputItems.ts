import { providerCallItem } from './providerTools';
import { customToolInput, type ToolBindings } from './toolBindings';
import { newResponseId, type MessageOutputItem, type ResponseItemStatus, type ToolCallOutputItem } from './wire';

export function messageItem(text: string, status: ResponseItemStatus, id = newResponseId('msg')): MessageOutputItem {
  return {
    type: 'message',
    id,
    status,
    role: 'assistant',
    content: status === 'in_progress' && text.length === 0 ? [] : [{ type: 'output_text', text, annotations: [] }],
  };
}

export function toolCallItem(
  bindings: ToolBindings,
  chatName: string,
  callId: string | undefined,
  argumentsJson: string,
  status: ResponseItemStatus,
  id?: string,
): ToolCallOutputItem {
  const bound = bindings.resolve(chatName);
  const namespace = bound.namespace ? { namespace: bound.namespace } : {};
  if (bound.kind === 'custom') {
    return {
      type: 'custom_tool_call',
      id: id ?? newResponseId('ctc'),
      call_id: callId || newResponseId('call'),
      name: bound.name,
      ...namespace,
      input: status === 'in_progress' ? '' : customToolInput(argumentsJson),
      status,
    };
  }
  if (bound.kind !== 'function') return providerCallItem(bound.kind, callId || newResponseId('call'), argumentsJson, status);
  return {
    type: 'function_call',
    id: id ?? newResponseId('fc'),
    call_id: callId || newResponseId('call'),
    name: bound.name,
    ...namespace,
    arguments: status === 'in_progress' ? '' : argumentsJson.length > 0 ? argumentsJson : '{}',
    status,
  };
}
