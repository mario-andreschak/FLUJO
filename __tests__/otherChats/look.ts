import type { ChatSource, TalkPart } from '@/backend/services/otherChats/types';
import { startReading } from '@/backend/services/otherChats/types';
import { inOrder } from '@/backend/services/otherChats/inOrder';

export async function partsOf(source: Pick<ChatSource, 'talk'>, reading = startReading()): Promise<TalkPart[]> {
  const parts: TalkPart[] = [];
  for await (const part of inOrder(source.talk(reading))) parts.push(part);
  return parts;
}

/** One line for each part: who, the words, the steps and files. */
export const linesOf = (parts: readonly TalkPart[]): string[] => parts.map(part => [
  `${part.by}:`,
  part.text.replace(/\s+/g, ' ').slice(0, 90),
  ...(part.by === 'ai' ? part.steps.map(step => `[${step.name}]`) : []),
  ...(part.files ?? []).map(file => `<${file.name ?? file.mimeType}>`),
].filter(Boolean).join(' '));
