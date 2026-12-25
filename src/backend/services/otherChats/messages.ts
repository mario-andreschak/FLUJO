import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { keepFiles, talkMessageOf } from '@/backend/execution/flow/chatFiles';
import { writeRunResource } from '@/backend/services/runResources';
import { mediaPartFromEntry } from '@/backend/services/runResources/toolResultMedia';
import { newUploadPath } from '@/backend/services/uploads';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { FileReference } from '@/shared/types/chatPage';
import { mediaTypeFromMime, type ModelMediaPart } from '@/shared/types/model/media';
import { COMPACTION_SUMMARY_MARKER } from '@/shared/summaryMarker';
import type { TalkFile, TalkPart } from './types';

const chunksOf = ({ data }: TalkFile) => Buffer.isBuffer(data) ? Readable.from([data]) : Readable.from(data);

async function uploadOf(file: TalkFile): Promise<FileReference> {
  const id = randomUUID();
  const kind = mediaTypeFromMime(file.mimeType);
  await pipeline(chunksOf(file), createWriteStream(await newUploadPath(id), { mode: 0o600 }));
  return { id, name: file.name ?? `${kind}.${file.mimeType.split('/')[1]?.replace(/\W.*$/, '') ?? 'bin'}`, mimeType: file.mimeType };
}

async function mediaOf(chat: string, files: readonly TalkFile[] = []): Promise<ModelMediaPart[]> {
  const media: ModelMediaPart[] = [];
  for (const file of files) {
    const chunks: Buffer[] = [];
    for await (const chunk of chunksOf(file)) chunks.push(chunk as Buffer);
    const entry = await writeRunResource({
      conversationId: chat, name: file.name, mimeType: file.mimeType, kind: 'blob', data: { base64: Buffer.concat(chunks).toString('base64') },
      producedBy: { source: 'tool-result' },
    });
    if ('skipped' in entry) throw Object.assign(new Error('There is not enough free space on the disk.'), { code: 'ENOSPC' });
    media.push(mediaPartFromEntry(entry, mediaTypeFromMime(file.mimeType)));
  }
  return media;
}

/** Turns the parts of a talk into the messages of one chat, in their order. */
export function messagesOf(chat: string, chatOfHelper: (helper: string) => string) {
  let time = 0;
  let lastAi: string | undefined;

  return async (part: TalkPart): Promise<FlujoChatMessage> => {
    const { id, text } = part;
    const timestamp = time = Math.max(part.at ?? time, time);
    switch (part.by) {
      case 'person': {
        lastAi = undefined;
        const files = await keepFiles(chat, await Promise.all((part.files ?? []).map(uploadOf)));
        return { ...await talkMessageOf(chat, { clientId: id, text, files }), timestamp };
      }
      case 'helper': {
        const senderConversationId = chatOfHelper(part.helper);
        return {
          id, role: 'user', timestamp, content: `[Agent result from ${part.name ?? senderConversationId} (${senderConversationId})]\n${text}`,
          agentMessage: { senderConversationId, senderName: part.name, recipientConversationId: chat, kind: 'completion' },
        };
      }
      case 'summary':
        return { id, role: 'assistant', timestamp, content: `${COMPACTION_SUMMARY_MARKER}\n${text}` };
      case 'step': {
        const media = await mediaOf(chat, part.files);
        return {
          id, role: 'tool', tool_call_id: part.step, timestamp, content: text,
          ...(part.failed ? { toolFailed: true as const } : {}), ...(media.length ? { media } : {}),
        };
      }
      case 'ai': {
        const media = await mediaOf(chat, part.files);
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
