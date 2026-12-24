import { v4 as uuidv4 } from 'uuid';
import { classifyAttachment, looksLikeText, type AttachmentClassification } from '@/shared/chatAttachments/formats';
import {
  FALLBACK_CHAT_ATTACHMENT_LIMITS,
  resolveChatAttachmentLimits,
  type AttachmentNote,
  type ChatAttachmentLimits,
  type ChatAttachmentSettings,
  type StoredAttachmentFile,
} from '@/shared/chatAttachments/limits';
import { UploadDiskFullError, uploadInParts } from '@/frontend/utils/uploadInParts';
import { createLogger } from '@/utils/logger';
import type { Attachment } from '@/shared/chatAttachments/apiContent';

const log = createLogger('frontend/components/Chat/attachmentIntake');

/**
 * Turns any file dropped, pasted or picked in the chat into an attachment
 * (#1224), whatever its size. Text, images, sound and video are read in the
 * browser. Documents (old Office formats too), archives, PDFs and unusual
 * images go to the server, which extracts text or converts them. Every file
 * ends up as a chip: what does not fit into the message is kept with the chat.
 */
export type PreparedResponse = { stored?: StoredAttachmentFile[] } & (
  | { kind: 'text'; text: string; note: AttachmentNote }
  | { kind: 'image'; dataUrl: string; mimeType: string; note: AttachmentNote }
  | { kind: 'pdf'; pages: number; hasText: boolean; note: AttachmentNote }
  | { kind: 'note'; note: AttachmentNote }
);

export interface IntakeServer {
  /** The most one message can carry on this computer. */
  machineDefaults(): Promise<{ maxInlineBytes: number } | undefined>;
  /** Brings a file to FLUJO and returns its upload id. */
  upload(file: File): Promise<string>;
  prepare(uploadId: string, file: File, classification: AttachmentClassification): Promise<PreparedResponse>;
}

function isPrepared(value: unknown): value is PreparedResponse {
  const record = value as { kind?: unknown; note?: { code?: unknown } } | null;
  return !!record && typeof record.kind === 'string' && typeof record.note?.code === 'string';
}

let machineDefaultsRequest: ReturnType<IntakeServer['machineDefaults']> | undefined;

export const httpIntakeServer: IntakeServer = {
  machineDefaults() {
    machineDefaultsRequest ??= Promise.resolve()
      .then(() => fetch('/api/chat/attachments'))
      .then(response => (response.ok ? response.json() : undefined))
      .then((body?: { defaults?: { maxInlineBytes?: unknown } }) => {
        const maxInlineBytes = body?.defaults?.maxInlineBytes;
        return typeof maxInlineBytes === 'number' ? { maxInlineBytes } : undefined;
      })
      .catch(() => undefined)
      .then(defaults => {
        // A failed answer is not kept: the next file asks again.
        if (!defaults) machineDefaultsRequest = undefined;
        return defaults;
      });
    return machineDefaultsRequest;
  },
  upload: uploadInParts,
  async prepare(uploadId, file, classification) {
    const query = new URLSearchParams({ upload: uploadId, name: file.name || 'attachment', type: classification.mimeType });
    const response = await fetch(`/api/chat/attachments?${query.toString()}`, { method: 'POST' });
    const body: unknown = await response.json().catch(() => undefined);
    if (isPrepared(body)) return body;
    throw new Error(`Attachment preparation answered ${response.status}`);
  },
};

/** Saved settings applied to this computer's defaults; small safe defaults if the server does not answer. */
export async function resolveIntakeLimits(
  settings: ChatAttachmentSettings | undefined,
  server: IntakeServer = httpIntakeServer,
): Promise<ChatAttachmentLimits> {
  const defaults = await server.machineDefaults().catch(() => undefined) ?? FALLBACK_CHAT_ATTACHMENT_LIMITS;
  return resolveChatAttachmentLimits(settings, defaults);
}

function readDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Failed to encode file')));
    reader.onerror = () => reject(reader.error ?? new Error('Error reading file'));
    reader.readAsDataURL(file);
  });
}

function readText(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Failed to read file')));
    reader.onerror = () => reject(reader.error ?? new Error('Error reading file'));
    reader.readAsText(file);
  });
}

function readBytes(file: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => (reader.result instanceof ArrayBuffer ? resolve(new Uint8Array(reader.result)) : reject(new Error('Failed to read file')));
    reader.onerror = () => reject(reader.error ?? new Error('Error reading file'));
    reader.readAsArrayBuffer(file);
  });
}

function displayName(file: File, classification: AttachmentClassification): string {
  if (file.name && !/^image\.\w+$/i.test(file.name)) return file.name;
  const extension = classification.mimeType.split('/')[1]?.split('+')[0] || 'bin';
  return classification.family === 'image' ? `Pasted image.${extension}` : file.name || `Pasted file.${extension}`;
}

/** A chip shown while the file is read; it is replaced by the finished attachment. */
export function pendingAttachment(file: File): Attachment {
  const classification = classifyAttachment(file.name, file.type);
  return {
    id: uuidv4(),
    type: 'document',
    content: '',
    originalName: displayName(file, classification),
    mimeType: classification.mimeType,
    size: file.size,
    format: classification.format,
    ...(classification.language ? { language: classification.language } : {}),
    pending: true,
  };
}

/** UTF-8 needs at most this many bytes for one character of a JavaScript string. */
const MAX_BYTES_PER_CHARACTER = 3;

async function asText(file: File, base: Attachment, limits: ChatAttachmentLimits, server: IntakeServer): Promise<Attachment | undefined> {
  if (!looksLikeText(await readBytes(file.slice(0, 4096)))) return undefined;
  const start = await readText(file.slice(0, limits.maxTextCharacters * MAX_BYTES_PER_CHARACTER + 4));
  const text: Attachment = { ...base, type: 'document', content: start, note: { code: 'text' } };
  if (start.length <= limits.maxTextCharacters) return text;
  const content = start.slice(0, limits.maxTextCharacters);
  const note: AttachmentNote = { code: 'text', shortened: { kept: content.length } };
  try {
    return { ...text, content, note, stored: [{ uploadId: await server.upload(file), text: true }] };
  } catch (error) {
    log.warn(`Only the start of ${file.name || '(unnamed)'} can be sent`, error);
    return { ...text, content, note: error instanceof UploadDiskFullError ? { ...note, values: { free: error.freeBytes } } : note };
  }
}

function noteOnly(base: Attachment, note: AttachmentNote, stored?: StoredAttachmentFile[]): Attachment {
  return { ...base, type: 'document', content: '', note, ...(stored ? { stored } : {}) };
}

/** A file the message cannot carry goes along as a whole for the AI's tools. */
async function keptFile(file: File, base: Attachment, note: AttachmentNote, server: IntakeServer): Promise<Attachment> {
  return noteOnly(base, note, [{ uploadId: await server.upload(file) }]);
}

async function fromServer(file: File, base: Attachment, classification: AttachmentClassification, server: IntakeServer): Promise<Attachment> {
  const prepared = await server.prepare(await server.upload(file), file, classification);
  const stored = prepared.stored ? { stored: prepared.stored } : {};
  switch (prepared.kind) {
    case 'text':
      return { ...base, ...stored, type: 'document', content: prepared.text, note: prepared.note };
    case 'image':
      return { ...base, type: 'image', content: prepared.dataUrl, mimeType: prepared.mimeType, note: prepared.note };
    case 'pdf':
      return { ...base, ...stored, type: 'document', content: await readDataUrl(file), mimeType: 'application/pdf', note: prepared.note };
    default:
      return noteOnly(base, prepared.note, prepared.stored);
  }
}

/** Read or convert one file. Never throws: a problem becomes a note on the chip. */
export async function fileToAttachment(
  file: File,
  limits: ChatAttachmentLimits,
  server: IntakeServer = httpIntakeServer,
  pending: Attachment = pendingAttachment(file),
): Promise<Attachment> {
  const classification = classifyAttachment(file.name, file.type);
  const { pending: _pending, ...base } = pending;
  try {
    switch (classification.family) {
      case 'text':
        return await asText(file, base, limits, server) ?? await keptFile(file, base, { code: 'name-only' }, server);
      case 'image':
        if (file.size > limits.maxInlineBytes) return await fromServer(file, base, classification, server);
        return { ...base, type: 'image', content: await readDataUrl(file), note: { code: 'image' } };
      case 'audio':
      case 'video':
        if (file.size > limits.maxInlineBytes) {
          return await keptFile(file, base, { code: 'too-large-to-send', values: { limit: limits.maxInlineBytes } }, server);
        }
        return { ...base, type: classification.family, content: await readDataUrl(file), note: { code: classification.family } };
      case 'binary':
        // Unknown extensions are often plain text (config files, logs, notes).
        return await asText(file, { ...base, format: 'Text' }, limits, server) ?? await keptFile(file, base, { code: 'name-only' }, server);
      default:
        return await fromServer(file, base, classification, server);
    }
  } catch (error) {
    log.warn(`Could not read attachment ${file.name || '(unnamed)'}`, error);
    if (error instanceof UploadDiskFullError) return noteOnly(base, { code: 'disk-full', values: { free: error.freeBytes } });
    return noteOnly(base, { code: 'failed' });
  }
}

/** Prepare files a few at a time so dropping a folder's worth does not flood the server. */
export async function filesToAttachments(
  files: File[],
  limits: ChatAttachmentLimits,
  onReady: (pendingId: string, attachment: Attachment) => void,
  server: IntakeServer = httpIntakeServer,
  pendings: Attachment[] = files.map(pendingAttachment),
  concurrency = 3,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const index = next++;
      onReady(pendings[index].id, await fileToAttachment(files[index], limits, server, pendings[index]));
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, worker));
}
