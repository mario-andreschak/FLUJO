import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { keepFiles, talkMessageOf } from '@/backend/execution/flow/chatFiles';
import { isDiskFull } from '@/backend/execution/flow/chatRequestError';
import { writeRunResource } from '@/backend/services/runResources';
import { mediaPartFromEntry } from '@/backend/services/runResources/toolResultMedia';
import { DiskFullError, newUploadPath } from '@/backend/services/uploads';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { mediaTypeFromMime } from '@/shared/types/model/media';
import { COMPACTION_SUMMARY_MARKER } from '@/shared/summaryMarker';
import { createLogger } from '@/utils/logger';
import type { TalkFile, TalkPart } from './types';

const log = createLogger('backend/services/otherChats/messages');

const chunksOf = ({ data }: TalkFile) => Buffer.isBuffer(data) ? Readable.from([data]) : Readable.from(data);

const nameOf = ({ name, mimeType }: TalkFile) => name ?? `${mediaTypeFromMime(mimeType)}.${mimeType.split('/')[1]?.replace(/\W.*$/, '') ?? 'bin'}`;

/** Keeps files with `keep`. One without content, or that cannot be kept, never stops the chat: its name stands in the message. */
async function keepEach<Kept>(text: string, files: readonly TalkFile[] = [], keep: (file: TalkFile) => Promise<Kept | undefined>) {
  const kept: Kept[] = [];
  const words = [text];
  for (const file of files) {
    const one = await keep(file).catch(error => {
      if (isDiskFull(error)) throw error;
      log.info('A file of a chat of another app stays out', { error });
      return undefined;
    });
    if (one) kept.push(one);
    else words.push(`(${nameOf(file)})`);
  }
  return { kept, text: words.filter(Boolean).join('\n\n') };
}

const filesOf = (chat: string, text: string, files?: readonly TalkFile[]) => keepEach(text, files, async file => {
  const upload = { id: randomUUID(), name: nameOf(file), mimeType: file.mimeType };
  const saved = createWriteStream(await newUploadPath(upload.id), { mode: 0o600 });
  await pipeline(chunksOf(file), saved);
  return saved.bytesWritten > 0 ? (await keepFiles(chat, [upload]))[0] : undefined;
});

const mediaOf = (chat: string, text: string, files?: readonly TalkFile[]) => keepEach(text, files, async file => {
  const chunks: Buffer[] = [];
  for await (const chunk of chunksOf(file)) chunks.push(chunk as Buffer);
  const bytes = Buffer.concat(chunks);
  if (bytes.length === 0) return undefined;
  const entry = await writeRunResource({
    conversationId: chat, name: `${nameOf(file)} (${randomUUID().slice(0, 8)})`, mimeType: file.mimeType, kind: 'blob',
    data: { base64: bytes.toString('base64') }, producedBy: { source: 'tool-result' },
  });
  if ('skipped' in entry) throw new DiskFullError(bytes.length, 0);
  return mediaPartFromEntry(entry, mediaTypeFromMime(file.mimeType));
});

/** Turns the parts of a talk into the messages of one chat, in their order. */
export function messagesOf(chat: string, chatOfHelper: (helper: string) => string) {
  let time = 0;
  let lastAi: string | undefined;

  return async (part: TalkPart): Promise<FlujoChatMessage> => {
    const { id } = part;
    const timestamp = time = Math.max(part.at ?? time, time);
    switch (part.by) {
      case 'person': {
        lastAi = undefined;
        const { kept: files, text } = await filesOf(chat, part.text, part.files);
        return { ...await talkMessageOf(chat, { clientId: id, text, files }), timestamp };
      }
      case 'helper': {
        const senderConversationId = chatOfHelper(part.helper);
        return {
          id, role: 'user', timestamp, content: `[Agent result from ${part.name ?? senderConversationId} (${senderConversationId})]\n${part.text}`,
          agentMessage: { senderConversationId, senderName: part.name, recipientConversationId: chat, kind: 'completion' },
        };
      }
      case 'summary':
        return { id, role: 'assistant', timestamp, content: `${COMPACTION_SUMMARY_MARKER}\n${part.text}` };
      case 'step': {
        const { kept: media, text } = await mediaOf(chat, part.text, part.files);
        return {
          id, role: 'tool', tool_call_id: part.step, timestamp, content: text,
          ...(part.failed ? { toolFailed: true as const } : {}), ...(media.length ? { media } : {}),
        };
      }
      case 'ai': {
        const { kept: media, text } = await mediaOf(chat, part.text, part.files);
        const ai = part.ai ?? '';
        const isOther = ai !== lastAi;
        lastAi = ai;
        return {
          id, role: 'assistant', timestamp, content: text,
          ...(part.steps.length ? {
            tool_calls: part.steps.map(step => ({
              id: step.id, type: 'function' as const, function: { name: step.name.replace(/[^\w-]/g, '_'), arguments: step.arguments },
            })),
          } : {}),
          ...(media.length ? { media } : {}),
          ...(isOther && ai ? { answeredBy: { kind: 'ai' as const, id: '', name: ai, ais: [], apps: [], level: 'matters' as const } } : {}),
        };
      }
    }
  };
}
