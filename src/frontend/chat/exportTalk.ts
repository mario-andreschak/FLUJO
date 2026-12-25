import type { I18nContextValue } from '@/frontend/contexts/I18nContext';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChatStore } from './store';
import { mediaOf, textOf } from './talk/messageContent';
import { speakerOf } from './talk/speaker';

const AT_ONCE = 500;

type Words = Pick<I18nContextValue, 't' | 'formatDate'>;

function written(message: FlujoChatMessage, { t, formatDate }: Words): string[] {
  if (message.role !== 'user' && message.role !== 'assistant') return [];
  const files = mediaOf(message).flatMap(({ name }) => name ? [`- ${name}`] : []);
  const said = [textOf(message).trim(), files.join('\n')].filter(Boolean);
  if (!said.length) return [];
  const speaker = speakerOf(message, t) ?? t(message.role === 'user' ? 'chat.messages.you' : 'chat.messages.agent');
  const when = formatDate(message.timestamp, { dateStyle: 'medium', timeStyle: 'short' });
  return [`## ${speaker} · ${when}`, ...said];
}

/** Everything that was said in a chat, from its first message on, as a text with headings. */
export async function writtenTalk(
  chatId: string,
  title: string,
  { ask, readMessages }: Pick<ChatStore, 'ask' | 'readMessages'>,
  words: Words,
): Promise<Blob> {
  const newestFirst: string[] = [];
  let before: string | undefined;
  do {
    const from = before;
    const page = await ask(() => readMessages(chatId, { limit: AT_ONCE, before: from }));
    newestFirst.push(page.messages.flatMap(message => written(message, words)).map(part => `${part}\n\n`).join(''));
    before = page.before;
  } while (before !== undefined);
  return new Blob([`# ${title}\n\n`, ...newestFirst.reverse()], { type: 'text/markdown;charset=utf-8' });
}

/** Takes out of a name what files cannot be called. */
export const fileNameOf = (title: string): string =>
  `${title.replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) || 'chat'}.md`;
