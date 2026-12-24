import { readAttachment } from '@/backend/services/chatAttachments/readAttachment';
import { fileFromPerson, readRunResourceRange, writeRunResource } from '@/backend/services/runResources';
import { isUploadId, uploadedFile, uploadPath } from '@/backend/services/uploads';
import { buildApiContent } from '@/shared/chatAttachments/apiContent';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { FileReference } from '@/shared/types/chatPage';
import type { RunResourceEntry } from '@/shared/types/runResources';
import { mediaTypeFromMime } from '@/shared/types/model/media';
import { fileErrorCode } from '@/utils/transientFileRetry';
import { ChatRequestError } from './chatRequestError';
import type { WaitingMessage } from './chatOutboxStore';

const contentUrl = ({ conversationId, id }: RunResourceEntry) =>
  `/v1/chat/conversations/${encodeURIComponent(conversationId)}/resources/${id}/content`;

const notHere = ({ name }: FileReference) => new ChatRequestError(400, `${name} is not here.`);

async function keepFile(chat: string, file: FileReference): Promise<FileReference> {
  if (!isUploadId(file.id)) throw notHere(file);
  const uploaded = await uploadedFile(file.id);
  if (uploaded && file.size !== undefined && uploaded.size !== file.size) throw notHere(file);
  const kept = await writeRunResource({
    conversationId: chat,
    name: `${file.name} (${file.id.slice(0, 8)})`,
    mimeType: file.mimeType,
    kind: 'blob',
    data: { file: uploadPath(file.id), id: file.id },
    producedBy: { source: 'user-input' },
  }).catch(error => {
    if (fileErrorCode(error) === 'ENOENT') throw notHere(file);
    throw error;
  });
  if ('skipped' in kept) throw notHere(file);
  return { ...file, size: kept.size, uri: kept.uri, href: contentUrl(kept) };
}

/** The files of a message stay with its chat from now on, for as long as the chat exists. */
export async function keepFiles(chat: string, files: readonly FileReference[]): Promise<FileReference[]> {
  const kept: FileReference[] = [];
  for (const file of files) kept.push(await keepFile(chat, file));
  return kept;
}

async function attachmentOf(file: FileReference) {
  const entry = file.uri ? await fileFromPerson(file.uri) : undefined;
  if (!entry) throw notHere(file);
  return readAttachment({
    id: file.id,
    name: file.name,
    mimeType: file.mimeType,
    size: entry.size,
    read: async () => {
      const read = await readRunResourceRange(entry.uri, 0, Number.MAX_SAFE_INTEGER, { at: Date.now(), source: 'res-ref' });
      if (!read) throw notHere(file);
      return read.data;
    },
  });
}

/** The message as it stands in the talk: the words of the person and what the AI gets of the files. */
export async function talkMessageOf(waiting: WaitingMessage): Promise<FlujoChatMessage> {
  const { clientId: id, text, files } = waiting;
  const message: FlujoChatMessage = { id, role: 'user', content: text, timestamp: Date.now() };
  if (!files?.length) return message;
  const attachments = [];
  for (const file of files) attachments.push(await attachmentOf(file));
  return {
    ...message,
    content: buildApiContent({ ...message, attachments }) as typeof message.content,
    media: files.map(({ name, mimeType, href, uri }) => ({
      type: mediaTypeFromMime(mimeType), name, mimeType, url: href, resourceUri: uri,
    })),
  };
}
