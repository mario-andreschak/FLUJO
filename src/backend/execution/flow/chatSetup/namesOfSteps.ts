import type { AnsweredBy, MessagePage } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import { agentOfChat, type ChatWithAgent } from './agentOfChat';

const SPEAKING = new Set<Flow['nodes'][number]['type']>(['process', 'subflow', 'human']);

export function namesOfSteps({ nodes }: Flow): AnsweredBy['steps'] {
  const speaking = nodes.filter(({ type, data }) => SPEAKING.has(type ?? data.type) && data.label);
  return speaking.length > 1 ? Object.fromEntries(speaking.map(({ id, data }) => [id, data.label])) : undefined;
}

/** The page with the names its steps have today, for answers from before FLUJO kept a record of them. */
export async function withNamesOfSteps<Page extends Pick<MessagePage, 'messages' | 'begin'>>(page: Page, chat: ChatWithAgent): Promise<Page> {
  const firstRecord = page.begin?.by ? 0 : page.messages.findIndex(({ answeredBy }) => answeredBy);
  const isNameless = ({ role, processNodeId }: MessagePage['messages'][number], index: number) =>
    role === 'assistant' && Boolean(processNodeId) && (firstRecord < 0 || index < firstRecord);
  if (!page.messages.some(isNameless)) return page;
  const agent = await agentOfChat(chat).catch(() => null);
  const names = agent && namesOfSteps(agent);
  if (!names) return page;
  return {
    ...page,
    messages: page.messages.map((message, index) => {
      const stepName = isNameless(message, index) && names[message.processNodeId!];
      return stepName ? { ...message, stepName } : message;
    }),
  };
}
