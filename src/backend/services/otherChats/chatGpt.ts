import { classifyAttachment } from '@/shared/chatAttachments/formats';
import { isRecord } from '@/shared/utils/records';
import type { FileOfExport } from './exportFile';
import { recordsIn, textIn, timeIn, type Fields } from './lines';
import type { ChatSource, TalkFile, TalkPart } from './types';

const FILE_ID = /^file[-_][A-Za-z0-9]+/;
/** The id in the name of a file of the export, or in the address a message has for it. */
export const fileIdIn = (name: string): string | undefined => FILE_ID.exec(name.split('/').at(-1)!)?.[0];

const NOT_FOR_PEOPLE = new Set(['user_editable_context', 'model_editable_context', 'thoughts', 'reasoning_recap', 'system_error']);
/** The marks of sources in an answer, which only the page of ChatGPT can show. */
const MARKS = /\uE200[^\uE201]*\uE201|【[^】]*†[^】]*】/g;

function wordsIn(content: Fields): string {
  const parts = Array.isArray(content.parts) ? content.parts : [content.text ?? content.result];
  return parts.flatMap(part => typeof part === 'string' ? part : isRecord(part) ? textIn(part.text) ?? [] : [])
    .join('\n\n').replace(MARKS, '').trim();
}

/** The files of a message. The name of one the export does not hold stands in the message. */
function filesIn(content: Fields, metadata: Fields, files: FileOfExport): { files: TalkFile[]; missing: string[] } {
  const attached = recordsIn(metadata.attachments);
  const shown = recordsIn(content.parts).flatMap(({ asset_pointer: pointer }) => typeof pointer === 'string' ? fileIdIn(pointer) ?? [] : []);
  const ids = new Set([...shown, ...attached.flatMap(({ id }) => textIn(id) ?? [])]);
  const found: TalkFile[] = [];
  const missing: string[] = [];
  for (const id of ids) {
    const about = attached.find(file => file.id === id);
    const name = textIn(about?.name);
    const file = files(id);
    if (file) found.push({ name: name ?? file.name, mimeType: textIn(about?.mime_type) ?? classifyAttachment(file.name).mimeType, data: file.data });
    else missing.push(name ?? id);
  }
  return { files: found, missing };
}

/** From the message the person saw last back to the first one. */
function wayOfTalk(mapping: Fields, current: unknown): Fields[] {
  const way: Fields[] = [];
  const seen = new Set<unknown>();
  for (let id = current; typeof id === 'string' && !seen.has(id);) {
    seen.add(id);
    const node = mapping[id];
    if (!isRecord(node)) break;
    if (isRecord(node.message)) way.unshift(node.message);
    id = node.parent;
  }
  return way;
}

function* partsOf(chat: Fields, files: FileOfExport): Generator<TalkPart> {
  let step: string | undefined;
  for (const message of wayOfTalk(chat.mapping as Fields, chat.current_node)) {
    const content = isRecord(message.content) ? message.content : {};
    const metadata = isRecord(message.metadata) ? message.metadata : {};
    const { role, name } = (isRecord(message.author) ? message.author : {}) as Fields;
    if (metadata.is_visually_hidden_from_conversation === true || NOT_FOR_PEOPLE.has(String(content.content_type))) continue;
    const id = String(message.id);
    const at = timeIn(message.create_time);
    const given = filesIn(content, metadata, files);
    const missing = given.missing.map(file => `(${file})`);
    const text = [wordsIn(content), ...missing].filter(Boolean).join('\n\n');
    const ai = textIn(metadata.model_slug);
    if (role === 'user' && (text || given.files.length)) yield { by: 'person', id, at, text, files: given.files };
    else if (role === 'assistant' && textIn(message.recipient) && message.recipient !== 'all') {
      step = id;
      yield { by: 'ai', id, at, ai, text: '', steps: [{ id, name: String(message.recipient), arguments: JSON.stringify({ input: text }) }] };
    } else if (role === 'assistant' && (text || given.files.length)) yield { by: 'ai', id, at, ai, text, files: given.files, steps: [] };
    else if (role === 'tool' && step) {
      yield { by: 'step', id, at, step, text, files: given.files };
      step = undefined;
    } else if (role === 'tool' && given.files.length + missing.length) yield { by: 'ai', id, at, ai: ai ?? textIn(name), text: missing.join('\n\n'), files: given.files, steps: [] };
  }
}

/** A chat of an export of ChatGPT. `undefined` when it is none. */
export function chatGptChat(chat: Fields, files: FileOfExport): ChatSource | undefined {
  const session = textIn(chat.conversation_id) ?? textIn(chat.id);
  if (!isRecord(chat.mapping) || !session) return undefined;
  const startedAt = timeIn(chat.create_time);
  return {
    app: 'chatgpt', session, title: textIn(chat.title) ?? '', startedAt, at: timeIn(chat.update_time) ?? startedAt ?? Date.now(),
    mark: `${chat.update_time} ${chat.current_node}`, bytes: 0,
    async *talk() { yield* partsOf(chat, files); },
  };
}
