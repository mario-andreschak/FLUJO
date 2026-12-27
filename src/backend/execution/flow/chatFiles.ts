import { isTextFile, readAttachment } from '@/backend/services/chatAttachments/readAttachment';
import { fileFromPerson, getRunResourceLocalPath, writeRunResource } from '@/backend/services/runResources';
import { DiskFullError, isUploadId, uploadedFile, uploadPath } from '@/backend/services/uploads';
import { buildApiContent, type Attachment } from '@/shared/chatAttachments/apiContent';
import type { StoredAttachmentFile } from '@/shared/chatAttachments/limits';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { FileReference } from '@/shared/types/chatPage';
import type { RunResourceEntry } from '@/shared/types/runResources';
import { mediaTypeFromMime, type ModelMediaPart } from '@/shared/types/model/media';
import { fileErrorCode } from '@/utils/transientFileRetry';
import { ChatRequestError } from './chatRequestError';
import type { WaitingMessage } from './chatOutboxStore';

const contentUrl = ({ conversationId, id }: RunResourceEntry) =>
  `/v1/chat/conversations/${encodeURIComponent(conversationId)}/resources/${id}/content`;

const notHere = ({ name }: FileReference) => new ChatRequestError(400, `${name} is not here.`, 'file-gone');

async function keepFile(chat: string, file: FileReference): Promise<FileReference> {
  if (!isUploadId(file.id)) throw notHere(file);
  const uploaded = await uploadedFile(file.id);
  if (uploaded && file.size !== undefined && uploaded.size !== file.size) throw notHere(file);
  const isText = uploaded !== undefined && await isTextFile(uploaded.path);
  const kept = await keep(chat, file, { upload: file.id, id: file.id, isText });
  return { ...file, size: kept.size, uri: kept.uri, href: contentUrl(kept) };
}

/** Moves an upload into the files of the chat. Asked again, it finds what was kept. */
async function keep(chat: string, file: FileReference, { upload, id, isText }: { upload: string; id: string; isText: boolean }): Promise<RunResourceEntry> {
  const kept = await writeRunResource({
    conversationId: chat,
    name: `${file.name} (${id.slice(0, 8)})`,
    mimeType: isText ? 'text/plain' : file.mimeType,
    kind: isText ? 'text' : 'blob',
    data: { file: uploadPath(upload), id },
    producedBy: { source: 'user-input' },
  }).catch(error => {
    if (fileErrorCode(error) === 'ENOENT') throw notHere(file);
    throw error;
  });
  if ('skipped' in kept) throw new DiskFullError(file.size ?? 0, 0);
  return kept;
}

/** The files of a message stay with its chat from now on, for as long as the chat exists. */
export async function keepFiles(chat: string, files: readonly FileReference[]): Promise<FileReference[]> {
  const kept: FileReference[] = [];
  for (const file of files) kept.push(await keepFile(chat, file));
  return kept;
}

/** The files of a message as the talk shows them. */
export const mediaOfFiles = (files: readonly FileReference[]): ModelMediaPart[] =>
  files.map(({ name, mimeType, href, uri }) => ({ type: mediaTypeFromMime(mimeType), name, mimeType, url: href, resourceUri: uri }));

async function attachmentOf(chat: string, file: FileReference): Promise<Attachment> {
  const entry = file.uri ? await fileFromPerson(file.uri) : undefined;
  const path = entry && await getRunResourceLocalPath(entry.uri);
  if (!path) throw notHere(file);
  const { attachment, wholeText, needsFile } = await readAttachment({ ...file, path, size: entry.size });
  const stored: StoredAttachmentFile[] = [];
  if (wholeText) {
    const { uri } = await keep(chat, file, { upload: wholeText, id: `${file.id}-text`, isText: true });
    stored.push({ uploadId: wholeText, text: true, uri });
  }
  if (needsFile) stored.push({ uploadId: file.id, uri: entry.uri, ...(attachment.note?.code === 'text' ? { text: true } : {}) });
  return { ...attachment, ...(stored.length ? { stored } : {}) };
}

/** The message as it stands in the talk: the words of the person and what the AI gets of the files. */
export async function talkMessageOf(chat: string, waiting: Pick<WaitingMessage, 'clientId' | 'text' | 'files' | 'from' | 'timeZone' | 'writtenBy'>): Promise<FlujoChatMessage> {
  const { clientId: id, text, files, from, timeZone, writtenBy } = waiting;
  const message: FlujoChatMessage = {
    id, role: 'user', content: text, timestamp: Date.now(), ...(from ? { injected: true, agentMessage: from } : {}),
    ...(timeZone ? { timeZone } : {}), ...(writtenBy ? { writtenBy } : {}),
  };
  if (!files?.length) return message;
  const attachments: Attachment[] = [];
  for (const file of files) attachments.push(await attachmentOf(chat, file));
  return {
    ...message,
    content: buildApiContent({ ...message, attachments }) as typeof message.content,
    written: text,
    media: mediaOfFiles(files),
  };
}
