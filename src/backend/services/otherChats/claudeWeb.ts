import { recordsIn, textIn, timeIn, type Fields } from './lines';
import type { ChatSource, TalkFile, TalkPart } from './types';

/** From the last message back to the first one, where the export says which one each answers. */
function wayOfTalk(messages: Fields[]): Fields[] {
  const byId = new Map(messages.map(message => [message.uuid, message]));
  if (!messages.every(({ parent_message_uuid: before }) => typeof before === 'string')) return messages;
  const way = new Set<Fields>();
  for (let message = messages.at(-1); message && !way.has(message); message = byId.get(message.parent_message_uuid)) way.add(message);
  return [...way].reverse();
}

function* partsOf(chat: Fields): Generator<TalkPart> {
  for (const message of wayOfTalk(recordsIn(chat.chat_messages))) {
    const id = String(message.uuid);
    const at = timeIn(message.created_at);
    const blocks = recordsIn(message.content);
    const said = blocks.filter(({ type }) => type === 'text').flatMap(({ text }) => textIn(text)?.trim() || []).join('\n\n') || (textIn(message.text) ?? '');
    if (message.sender === 'human') {
      const texts = recordsIn(message.attachments);
      const files = texts.flatMap(({ file_name: name, extracted_content: text }): TalkFile[] =>
        typeof text === 'string' ? [{ name: textIn(name), mimeType: 'text/plain', data: Buffer.from(text) }] : []);
      const missing = recordsIn(message.files).flatMap(({ file_name: name }) => textIn(name) && !texts.some(text => text.file_name === name) ? [`(${name})`] : []);
      const text = [said, ...missing].filter(Boolean).join('\n\n');
      if (text || files.length) yield { by: 'person', id, at, text, files };
      continue;
    }
    if (blocks.length === 0) {
      if (said) yield { by: 'ai', id, at, text: said, steps: [] };
      continue;
    }
    let open: TalkPart & { by: 'ai' } | undefined;
    let step = '';
    for (const [index, block] of blocks.entries()) {
      const place = index ? `${id}-${index}` : id;
      if (block.type === 'text' && textIn(block.text)?.trim()) {
        if (open?.steps.length) { yield open; open = undefined; }
        open ??= { by: 'ai', id: place, at, text: '', steps: [] };
        open.text = [open.text, String(block.text).trim()].filter(Boolean).join('\n\n');
      } else if (block.type === 'tool_use') {
        open ??= { by: 'ai', id: place, at, text: '', steps: [] };
        step = textIn(block.id) ?? place;
        open.steps.push({ id: step, name: String(block.name), arguments: JSON.stringify(block.input ?? {}) });
      } else if (block.type === 'tool_result') {
        if (open) { yield open; open = undefined; }
        const text = typeof block.content === 'string' ? block.content : recordsIn(block.content).flatMap(({ text: part }) => textIn(part) ?? []).join('\n\n');
        yield { by: 'step', id: place, at, step: textIn(block.tool_use_id) ?? step, text, ...(block.is_error === true ? { failed: true } : {}) };
      }
    }
    if (open) yield open;
  }
}

/** A chat of an export of Claude. `undefined` when it is none. */
export function claudeChat(chat: Fields): ChatSource | undefined {
  const session = textIn(chat.uuid);
  if (!Array.isArray(chat.chat_messages) || !session) return undefined;
  const startedAt = timeIn(chat.created_at);
  return {
    app: 'claude', session, title: textIn(chat.name) ?? '', startedAt, at: timeIn(chat.updated_at) ?? startedAt ?? Date.now(),
    mark: `${chat.updated_at} ${chat.chat_messages.length}`, bytes: 0,
    async *talk() { yield* partsOf(chat); },
  };
}
