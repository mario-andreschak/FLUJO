import { randomUUID } from 'node:crypto';
import { isTextFile, readAttachment } from '@/backend/services/chatAttachments/readAttachment';
import {
  copyFileFromPerson, fileFromPerson, getRunResourceLocalPath, writeRunResource, type WriteRunResourceResult,
} from '@/backend/services/runResources';
import { DiskFullError, discardUpload, isUploadId, uploadedFile, uploadPath } from '@/backend/services/uploads';
import { buildApiContent, type Attachment } from '@/shared/chatAttachments/apiContent';
import { classifyAttachment } from '@/shared/chatAttachments/formats';
import type { StoredAttachmentFile } from '@/shared/chatAttachments/limits';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { FileReference } from '@/shared/types/chatPage';
import type { RunResourceEntry } from '@/shared/types/runResources';
import { mediaTypeFromMime, type ModelMediaPart } from '@/shared/types/model/media';
import { fileErrorCode } from '@/utils/transientFileRetry';
import { ChatRequestError } from './chatRequestError';
import type { WaitingMessage } from './chatOutboxStore';

const contentUrl = ({ conversationId, id }: Pick<RunResourceEntry, 'conversationId' | 'id'>) =>
  `/v1/chat/conversations/${encodeURIComponent(conversationId)}/resources/${id}/content`;

const notHere = ({ name }: FileReference) => new ChatRequestError(400, `${name} is not here.`, 'file-gone');

function isStored(kept: WriteRunResourceResult, { size = 0 }: FileReference): RunResourceEntry {
  if ('skipped' in kept) throw new DiskFullError(size, 0);
  return kept;
}

/** The address of a picture or sound that holds the whole file. Messages from before FLUJO kept files with a chat have it. */
const WHOLE_FILE = /^data:([^;,]+);base64,/;

async function keepWholeFile(chat: string, file: FileReference): Promise<FileReference | undefined> {
  const [start, mimeType] = WHOLE_FILE.exec(file.href ?? '') ?? [];
  if (!start) return undefined;
  const name = file.name || mimeType.replace('/', '.');
  const { id, size, uri, conversationId } = isStored(await writeRunResource({
    conversationId: chat, name: `${name} (${randomUUID().slice(0, 8)})`, mimeType, kind: 'blob',
    data: { base64: file.href!.slice(start.length) }, producedBy: { source: 'user-input' },
  }), file);
  return { ...file, id, name, mimeType, size, uri, href: contentUrl({ conversationId, id }) };
}

/** A file of an earlier message goes along again, also with a message of another chat. */
async function keepAgain(chat: string, file: FileReference): Promise<FileReference | undefined> {
  const copy = file.uri ? await copyFileFromPerson(file.uri, chat) : null;
  if (!copy) return undefined;
  const kept = isStored(copy, file);
  return { ...file, id: kept.id, size: kept.size, uri: kept.uri, href: contentUrl(kept) };
}

async function keepUpload(chat: string, file: FileReference): Promise<FileReference> {
  if (!isUploadId(file.id)) throw notHere(file);
  const uploaded = await uploadedFile(file.id);
  if (uploaded && file.size !== undefined && uploaded.size !== file.size) throw notHere(file);
  const { family, mimeType } = classifyAttachment(file.name, file.mimeType);
  const effectiveMimeType = file.mimeType || mimeType;
  const isText = family === 'text' || (family === 'binary' && uploaded !== undefined && await isTextFile(uploaded.path));
  const kept = await keep(chat, { ...file, mimeType: effectiveMimeType }, { upload: file.id, id: file.id, isText });
  return { ...file, ...(effectiveMimeType ? { mimeType: effectiveMimeType } : {}), size: kept.size, uri: kept.uri, href: contentUrl(kept) };
}

const isWebAddress = (address: string | undefined): address is string => {
  if (!address || !/^https?:\/\//i.test(address)) return false;
  try {
    const { protocol } = new URL(address);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
};

function keepWebPicture(file: FileReference): FileReference | undefined {
  const href = isWebAddress(file.href) ? file.href : isWebAddress(file.uri) ? file.uri : undefined;
  if (!href || (file.mimeType !== undefined && !file.mimeType.toLowerCase().startsWith('image/'))) return undefined;
  const { uri: _uri, ...kept } = file;
  return { ...kept, href, mimeType: file.mimeType ?? 'image/*' };
}

const keepFile = async (chat: string, file: FileReference): Promise<FileReference> =>
  await keepAgain(chat, file) ?? await keepWholeFile(chat, file) ?? keepWebPicture(file) ?? await keepUpload(chat, file);

/** Moves an upload into the files of the chat. Asked again, it finds what was kept. */
async function keep(chat: string, file: FileReference, { upload, id, isText }: { upload: string; id: string; isText: boolean }): Promise<RunResourceEntry> {
  return isStored(await writeRunResource({
    conversationId: chat,
    name: `${file.name} (${id.slice(0, 8)})`,
    mimeType: isText ? 'text/plain' : file.mimeType,
    kind: isText ? 'text' : 'blob',
    data: { file: uploadPath(upload), id },
    producedBy: { source: 'user-input' },
  }).catch(error => {
    if (fileErrorCode(error) === 'ENOENT') throw notHere(file);
    throw error;
  }), file);
}

/** The files of a message stay with its chat from now on, for as long as the chat exists. */
export async function keepFiles(chat: string, files: readonly FileReference[]): Promise<FileReference[]> {
  const kept: FileReference[] = [];
  for (const file of files) kept.push(await keepFile(chat, file));
  return kept;
}

/** The files of a message as the talk shows them. */
export const mediaOfFiles = (files: readonly FileReference[]): ModelMediaPart[] =>
  files.map(({ name, mimeType, href, uri }) => ({
    type: mediaTypeFromMime(mimeType),
    ...(name ? { name } : {}),
    ...(mimeType && !mimeType.endsWith('/*') ? { mimeType } : {}),
    url: href,
    ...(uri ? { resourceUri: uri } : {}),
  }));

async function attachmentOf(chat: string, file: FileReference): Promise<Attachment> {
  if (!file.uri && isWebAddress(file.href) && (file.mimeType ?? 'image/*').toLowerCase().startsWith('image/')) {
    return {
      id: file.id,
      type: 'image',
      content: file.href,
      ...(file.name ? { originalName: file.name } : {}),
      ...(file.mimeType && !file.mimeType.endsWith('/*') ? { mimeType: file.mimeType } : {}),
    };
  }
  const entry = file.uri ? await fileFromPerson(file.uri) : undefined;
  const path = entry && await getRunResourceLocalPath(entry.uri);
  if (!path) throw notHere(file);
  const { attachment, wholeText, needsFile } = await readAttachment({ ...file, path, size: entry.size });
  const stored: StoredAttachmentFile[] = [];
  if (wholeText) {
    try {
      const { uri } = await keep(chat, { ...file, name: `${file.name}.txt` }, {
        upload: wholeText, id: `${file.id.slice(0, 59)}-text`, isText: true,
      });
      stored.push({ uploadId: wholeText, text: true, uri });
    } finally {
      await discardUpload(wholeText);
    }
  }
  if (needsFile) stored.push({ uploadId: file.id, uri: entry.uri, ...(attachment.note?.code === 'text' ? { text: true } : {}) });
  return { ...attachment, ...(stored.length ? { stored } : {}) };
}

/** The message as it stands in the talk: the words of the person and what the AI gets of the files. */
export async function talkMessageOf(chat: string, waiting: Pick<WaitingMessage, 'clientId' | 'text' | 'files' | 'skills' | 'from' | 'timeZone' | 'writtenBy'>): Promise<FlujoChatMessage> {
  const { clientId: id, text, files, skills, from, timeZone, writtenBy } = waiting;
  const message: FlujoChatMessage = {
    id, role: 'user', content: text, timestamp: Date.now(), ...(from ? { injected: true, agentMessage: from } : {}),
    ...(skills?.length ? { skills: [...skills] } : {}), ...(timeZone ? { timeZone } : {}), ...(writtenBy ? { writtenBy } : {}),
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
