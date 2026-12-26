import { promises as fs } from 'node:fs';
import { classifyAttachment, looksLikeText, utf16Of, type AttachmentClassification } from '@/shared/chatAttachments/formats';
import type { AttachmentNote, ChatAttachmentLimits, StoredAttachmentFile } from '@/shared/chatAttachments/limits';
import { discardUpload, DiskFullError, TextUpload, uploadedFile, type UploadedFile } from '@/backend/services/uploads';
import { createLogger } from '@/utils/logger';
import { extractArchiveText } from './archiveText';
import { isCompoundFile, LegacyOfficeError } from './compoundFile';
import { convertImage, ImageConvertError } from './imageConvert';
import { extractLegacyOfficeText } from './legacyOffice';
import { heldCharacters, readableFileBytes } from './limits';
import { detectOfficeKind, extractOfficeText } from './officeText';
import { extractPdfText, PdfReadError } from './pdfText';
import { TextBudget, yieldToEventLoop } from './textBudget';
import { openZip } from './zipEntries';
import { oneAfterTheOther } from '@/utils/oneAfterTheOther';

const log = createLogger('backend/services/chatAttachments/prepare');

/** What the chat composer attaches after the server looked at a file (#1224). */
export type ReadAttachment =
  /** Text that replaces the file, up to the limit: extracted from a document, archive or oversized PDF. */
  | { kind: 'text'; text: string; total: number; note: AttachmentNote }
  /** A converted or shrunk image to send instead of the original. */
  | { kind: 'image'; dataUrl: string; mimeType: string; note: AttachmentNote }
  /** The PDF is sent as it is; models that cannot read PDFs get its text later. */
  | { kind: 'pdf'; pages: number; hasText: boolean; note: AttachmentNote }
  /** Nothing readable: only a short note with the name reaches the model. */
  | { kind: 'note'; note: AttachmentNote };

/** `stored`: what does not go with the message itself, for the chat to keep. */
export type PreparedAttachment = ReadAttachment & { stored?: StoredAttachmentFile[] };

function extensionOf(name: string): string {
  const base = name.toLowerCase();
  if (base.endsWith('.tar.gz')) return 'tgz';
  return base.includes('.') ? base.slice(base.lastIndexOf('.') + 1) : '';
}

function failed(reason: string): ReadAttachment {
  return { kind: 'note', note: { code: 'failed', values: { reason } } };
}

/** The text of a document as read so far, and whether anything of it had to be left out. */
function documentText(out: TextBudget, note: AttachmentNote): Extract<ReadAttachment, { kind: 'text' }> {
  return {
    kind: 'text',
    text: out.toString() || '(The document has no text.)',
    total: out.length,
    note: out.cut ? { ...note, incomplete: true } : note,
  };
}

/** A text file as it is: its start, and how long the whole is. */
async function plainText(bytes: Uint8Array, maxCharacters: number): Promise<ReadAttachment> {
  const decoder = new TextDecoder('utf-8');
  const pieceBytes = 1024 * 1024;
  let text = '';
  let total = 0;
  for (let at = 0; at < bytes.length; at += pieceBytes) {
    const piece = decoder.decode(bytes.subarray(at, at + pieceBytes), { stream: at + pieceBytes < bytes.length });
    text += piece.slice(0, Math.max(0, maxCharacters - total));
    total += piece.length;
    await yieldToEventLoop();
  }
  return { kind: 'text', text, total, note: { code: 'text' } };
}

const startsWithZip = (bytes: Uint8Array) => bytes[0] === 0x50 && bytes[1] === 0x4b;

/**
 * Word, Excel and PowerPoint files by what they contain: the ZIP formats,
 * the old compound-file formats, and the HTML or CSV text many programs save
 * under an Office name.
 */
async function officeDocument(
  bytes: Uint8Array,
  name: string,
  kind: AttachmentClassification,
  out: TextBudget,
  maxCharacters: number,
): Promise<ReadAttachment> {
  if (isCompoundFile(bytes)) {
    const format = await extractLegacyOfficeText(bytes, out);
    return documentText(out, { code: 'text-extracted', values: { format } });
  }
  if (startsWithZip(bytes) || kind.family === 'document') {
    const zip = await openZip(bytes);
    const office = await detectOfficeKind(zip, extensionOf(name));
    if (!office) return failed('not-a-document');
    await extractOfficeText(zip, office, out);
    return documentText(out, { code: 'text-extracted', values: { format: kind.format } });
  }
  if (looksLikeText(bytes.subarray(0, 4096))) return plainText(bytes, maxCharacters);
  return { kind: 'note', note: { code: 'legacy-office', values: { format: kind.format } } };
}

const readers = new Map<string, Promise<unknown>>();

/** One file is open at a time, so several large ones never share the memory; the others wait their turn. */
const inTurn = <T>(read: () => Promise<T>): Promise<T> => oneAfterTheOther(readers, 'file', read);

/** What a message can carry of a file. */
export interface FileForMessage {
  read: ReadAttachment;
  /** The upload that holds the whole text, when only its start goes with the message. */
  wholeText?: string;
  /** The file itself is needed for what the message does not carry. */
  needsFile: boolean;
}

interface ReadingOptions { name: string; mimeType?: string; limits: ChatAttachmentLimits }

export function readFileForMessage(file: UploadedFile, { name, mimeType, limits }: ReadingOptions): Promise<FileForMessage> {
  return inTurn(async () => {
    if (file.size > readableFileBytes()) return { read: { kind: 'note', note: { code: 'too-large' } }, needsFile: true };

    const whole = await TextUpload.create();
    try {
      const out = new TextBudget({ maxCharacters: limits.maxTextCharacters, maxHeldCharacters: heldCharacters(), store: whole });
      const read = await readChatAttachment({ bytes: await fs.readFile(file.path), name, mimeType, limits, out });
      if (read.kind === 'note') {
        await whole.discard();
        return { read, needsFile: true };
      }
      const isShortened = read.kind === 'text' && read.total > limits.maxTextCharacters;
      const answer = {
        ...read,
        note: { ...read.note, ...(isShortened ? { shortened: { kept: limits.maxTextCharacters, total: read.total } } : {}) },
      };
      if (isPlainText(read)) return { read: answer, needsFile: isShortened };
      const wholeText = read.kind === 'pdf' && !read.hasText ? undefined : await whole.finish();
      if (!wholeText) await whole.discard();
      return { read: answer, ...(wholeText ? { wholeText } : {}), needsFile: read.note.code === 'archive' || read.note.incomplete === true };
    } catch (error) {
      await whole.discard();
      throw error;
    }
  });
}

const isPlainText = (read: ReadAttachment) => read.kind === 'text' && read.note.code === 'text';

/**
 * Reads one uploaded file for the chat. What is too long for the message is
 * kept whole for the AI to read by itself; a file that nothing, or not all,
 * can be read from is kept as it is, and so is an archive, for what is in it
 * besides text.
 */
export async function prepareUploadedAttachment(
  { uploadId, ...options }: ReadingOptions & { uploadId: string },
): Promise<PreparedAttachment> {
  const file = await uploadedFile(uploadId);
  if (!file) return failed('damaged');
  const { read, wholeText, needsFile } = await readFileForMessage(file, options);
  if (!needsFile) await discardUpload(uploadId);
  const stored: StoredAttachmentFile[] = [
    ...(wholeText ? [{ uploadId: wholeText, text: true }] : []),
    ...(needsFile ? [{ uploadId, ...(isPlainText(read) ? { text: true } : {}) }] : []),
  ];
  return stored.length > 0 ? { ...read, stored } : read;
}

interface AttachmentBytes {
  bytes: Uint8Array;
  name: string;
  mimeType?: string;
  limits: ChatAttachmentLimits;
  out?: TextBudget;
}

/** For a file that is in memory already. */
export const readChatAttachmentInTurn = (input: AttachmentBytes) => inTurn(() => readChatAttachment(input));

export async function readChatAttachment(input: AttachmentBytes): Promise<ReadAttachment> {
  const { bytes, name, limits } = input;
  const { out = new TextBudget({ maxCharacters: limits.maxTextCharacters }) } = input;
  const kind = classifyAttachment(name, input.mimeType);

  try {
    switch (kind.family) {
      case 'document':
      case 'legacy-office':
        return await officeDocument(bytes, name, kind, out, limits.maxTextCharacters);
      case 'archive': {
        const { files } = await extractArchiveText(bytes, name, out);
        return documentText(out, { code: 'archive', values: { files } });
      }
      case 'pdf': {
        const { pages, hasText } = await extractPdfText(bytes, out);
        if (bytes.byteLength <= limits.maxInlineBytes) {
          return { kind: 'pdf', pages, hasText, note: { code: hasText ? 'pdf' : 'pdf-no-text', values: { pages } } };
        }
        if (!hasText) {
          return { kind: 'note', note: { code: 'too-large-to-send', values: { limit: limits.maxInlineBytes } } };
        }
        return documentText(out, { code: 'pdf-as-text', values: { pages } });
      }
      case 'image':
      case 'image-convert': {
        const image = await convertImage(bytes, kind.mimeType, limits.maxInlineBytes).catch(async (error: unknown) => {
          // Most iPhone photos are HEIC with HEVC, which this computer cannot decode.
          // Gemini reads them as they are, so the original is kept for it.
          if (/^image\/hei[cf]$/.test(kind.mimeType) && bytes.byteLength <= limits.maxInlineBytes) return undefined;
          throw error;
        });
        if (!image) {
          return {
            kind: 'image',
            dataUrl: `data:${kind.mimeType};base64,${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')}`,
            mimeType: kind.mimeType,
            note: { code: 'image-original', values: { format: kind.format } },
          };
        }
        return {
          kind: 'image',
          dataUrl: `data:${image.mimeType};base64,${image.bytes.toString('base64')}`,
          mimeType: image.mimeType,
          note: kind.family === 'image'
            ? { code: 'image-reduced', values: { width: image.width, height: image.height } }
            : { code: 'image-converted', values: { format: kind.format } },
        };
      }
      default: {
        const utf16 = utf16Of(bytes);
        if (utf16) {
          out.push(new TextDecoder(utf16).decode(bytes));
          return documentText(out, { code: 'text-extracted', values: { format: kind.format } });
        }
        if (looksLikeText(bytes.subarray(0, 4096))) return await plainText(bytes, limits.maxTextCharacters);
        return { kind: 'note', note: { code: 'name-only' } };
      }
    }
  } catch (error) {
    if (error instanceof DiskFullError) throw error;
    if (error instanceof PdfReadError) return failed(error.reason === 'password' ? 'password' : 'damaged');
    if (error instanceof LegacyOfficeError) {
      if (error.reason === 'unsupported') return { kind: 'note', note: { code: 'legacy-office', values: { format: kind.format } } };
      return failed(error.reason);
    }
    if (error instanceof ImageConvertError) return failed('image');
    log.warn(`Could not prepare chat attachment (${kind.family})`, error);
    return failed('damaged');
  }
}
