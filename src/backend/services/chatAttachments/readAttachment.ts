import { promises as fs } from 'node:fs';
import type { Attachment } from '@/shared/chatAttachments/apiContent';
import { classifyAttachment, looksLikeText } from '@/shared/chatAttachments/formats';
import { currentChatAttachmentLimits } from './limits';
import { readFileForMessage } from './prepare';

export interface FileOnServer {
  id: string;
  name: string;
  mimeType?: string;
  path: string;
  size: number;
}

export interface ReadFileOnServer {
  attachment: Attachment;
  /** The upload that holds the whole text, when only its start goes with the message. */
  wholeText?: string;
  /** The AI needs the file itself for what the message does not carry. */
  needsFile: boolean;
}

const dataUrl = (mimeType: string, bytes: Buffer) => `data:${mimeType};base64,${bytes.toString('base64')}`;

export async function isTextFile(path: string): Promise<boolean> {
  const file = await fs.open(path);
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(4096), 0, 4096, 0);
    return looksLikeText(buffer.subarray(0, bytesRead));
  } finally {
    await file.close();
  }
}

/** What the AI gets of a file. A file it cannot get anything of becomes a note, never an error. */
export async function readAttachment({ id, name, mimeType, path, size }: FileOnServer): Promise<ReadFileOnServer> {
  const limits = await currentChatAttachmentLimits();
  const { family, format, language, mimeType: type } = classifyAttachment(name, mimeType);
  const attachment: Attachment = {
    id, type: 'document', content: '', originalName: name, mimeType: type, size, format, ...(language ? { language } : {}),
  };
  const fitsMessage = size <= limits.maxInlineBytes;
  if (family === 'audio' || family === 'video') {
    if (!fitsMessage) {
      return { attachment: { ...attachment, note: { code: 'too-large-to-send', values: { limit: limits.maxInlineBytes } } }, needsFile: true };
    }
    return { attachment: { ...attachment, type: family, content: dataUrl(type, await fs.readFile(path)), note: { code: family } }, needsFile: false };
  }
  if (family === 'image' && fitsMessage) {
    return { attachment: { ...attachment, type: 'image', content: dataUrl(type, await fs.readFile(path)), note: { code: 'image' } }, needsFile: false };
  }
  const { read, ...more } = await readFileForMessage({ path, size }, { name, mimeType, limits });
  switch (read.kind) {
    case 'text': return { ...more, attachment: { ...attachment, content: read.text, note: read.note } };
    case 'image': return { ...more, attachment: { ...attachment, type: 'image', content: read.dataUrl, mimeType: read.mimeType, note: read.note } };
    case 'pdf': return {
      ...more, attachment: { ...attachment, content: dataUrl('application/pdf', await fs.readFile(path)), mimeType: 'application/pdf', note: read.note },
    };
    default: return { ...more, attachment: { ...attachment, note: read.note } };
  }
}
