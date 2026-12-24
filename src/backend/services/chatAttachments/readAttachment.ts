import type { Attachment } from '@/shared/chatAttachments/apiContent';
import { classifyAttachment } from '@/shared/chatAttachments/formats';
import { currentChatAttachmentLimits } from './limits';
import { prepareChatAttachment } from './prepare';

export interface FileOnServer {
  id: string;
  name: string;
  mimeType?: string;
  size: number;
  read(): Promise<Buffer>;
}

const dataUrl = (mimeType: string, bytes: Buffer) => `data:${mimeType};base64,${bytes.toString('base64')}`;

/** What the AI gets of a file. A file it cannot get anything of becomes a note, never an error. */
export async function readAttachment({ id, name, mimeType, size, read }: FileOnServer): Promise<Attachment> {
  const limits = await currentChatAttachmentLimits();
  const kind = classifyAttachment(name, mimeType);
  const attachment: Attachment = {
    id,
    type: 'document',
    content: '',
    originalName: name,
    mimeType: kind.mimeType,
    size,
    format: kind.format,
    ...(kind.language ? { language: kind.language } : {}),
  };
  if (size > limits.maxFileBytes) {
    return { ...attachment, note: { code: 'too-large', values: { limit: limits.maxFileBytes } } };
  }
  const isSoundOrFilm = kind.family === 'audio' || kind.family === 'video';
  if (isSoundOrFilm && size > limits.maxInlineBytes) {
    return { ...attachment, note: { code: 'too-large-to-send', values: { limit: limits.maxInlineBytes } } };
  }
  const bytes = await read();
  if (isSoundOrFilm || (kind.family === 'image' && size <= limits.maxInlineBytes)) {
    const type = kind.family as 'audio' | 'video' | 'image';
    return { ...attachment, type, content: dataUrl(kind.mimeType, bytes), note: { code: type } };
  }
  const prepared = await prepareChatAttachment({ bytes, name, mimeType, limits });
  switch (prepared.kind) {
    case 'text': return { ...attachment, content: prepared.text, note: prepared.note };
    case 'image': return { ...attachment, type: 'image', content: prepared.dataUrl, mimeType: prepared.mimeType, note: prepared.note };
    case 'pdf': return { ...attachment, content: dataUrl('application/pdf', bytes), mimeType: 'application/pdf', note: prepared.note };
    default: return { ...attachment, note: prepared.note };
  }
}
