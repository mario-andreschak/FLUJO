import path from 'node:path';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { toolMediaData, toolMediaMime, toolMediaType } from '@/backend/services/runResources/toolResultMedia';
import { buildApiContent, type ApiContentPart } from '@/shared/chatAttachments/apiContent';
import { classifyAttachment } from '@/shared/chatAttachments/formats';
import { currentChatAttachmentLimits, heldCharacters } from './limits';
import { pagePictureCount, pdfForReading } from './modelInput';
import { readChatAttachmentInTurn } from './prepare';
import { attachmentOf } from './readAttachment';

type Item = CallToolResult['content'][number];

const uriOf = (item: Item) => item.type === 'resource' ? item.resource.uri : undefined;

function nameOf(uri: string | undefined): string {
  if (!uri) return '';
  try {
    return decodeURIComponent(path.posix.basename(new URL(uri).pathname));
  } catch {
    return path.posix.basename(uri);
  }
}

function itemOf(part: ApiContentPart): Item[] {
  if (part.type === 'text') return [{ type: 'text', text: part.text }];
  const [, mimeType, data] = (part.type === 'image_url' && /^data:([^;,]+);base64,([\s\S]*)$/.exec(part.image_url.url)) || [];
  return data ? [{ type: 'image', mimeType, data }] : [];
}

/** What an AI reads of a file it gets as the result of a tool: the same as of a file in a message. */
async function readFile(name: string, mimeType: string | undefined, bytes: Buffer): Promise<Item[]> {
  const limits = { ...await currentChatAttachmentLimits(), maxTextCharacters: heldCharacters() };
  const read = await readChatAttachmentInTurn({ bytes, name, mimeType, limits });
  if (read.kind === 'pdf') {
    return (await pdfForReading(bytes, name || 'file.pdf', { pictures: read.hasText ? 0 : pagePictureCount({}), limits })).flatMap(itemOf);
  }
  const isForFewAIs = read.note.code === 'image-original';
  const attachment = attachmentOf({ id: '', name, mimeType, size: bytes.length }, isForFewAIs ? { kind: 'note', note: { code: 'failed', values: { reason: 'image' } } } : read);
  const parts = buildApiContent({ id: '', role: 'user', content: '', timestamp: 0, attachments: [attachment] });
  return typeof parts === 'string' ? [{ type: 'text', text: parts }] : parts.flatMap(itemOf);
}

const marksOf = ({ _meta }: CallToolResult) => _meta?.flujo as { filesRead?: true } | undefined;

/** The answer with its files read, or `undefined` when none is in it. */
async function withFilesRead(result: CallToolResult): Promise<CallToolResult | undefined> {
  const { content: items, structuredContent } = result;
  if (!items.some(item => toolMediaData(item))) return undefined;
  const { maxInlineBytes } = await currentChatAttachmentLimits();
  const content: Item[] = [];
  const beside: Item[] = [];
  const read: Item[] = [];
  for (const item of items) {
    const base64 = toolMediaData(item);
    const media = toolMediaType(item);
    if (!base64 || (media && media !== 'image')) {
      content.push(item);
      continue;
    }
    const mimeType = toolMediaMime(item);
    const bytes = Buffer.from(base64, 'base64');
    if (media && classifyAttachment('', mimeType).family === 'image' && bytes.length <= maxInlineBytes) {
      content.push(item);
      continue;
    }
    const readable = await readFile(nameOf(uriOf(item)), mimeType, bytes);
    read.push(...readable);
    if (media) content.push(...readable);
    else {
      content.push(item);
      beside.push(...readable);
    }
  }
  if (!read.length) return undefined;
  const text = read.flatMap(item => item.type === 'text' ? [item.text] : []).join('\n\n');
  return {
    ...result,
    content: [...content, ...beside],
    ...(structuredContent ? { structuredContent: { ...structuredContent, content: text } } : {}),
    _meta: { ...result._meta, flujo: { ...marksOf(result), filesRead: true } },
  };
}

/**
 * Bytes in the answer of a tool say nothing to an AI. A document gets its text
 * or pictures of its pages beside it, and a picture in a format AIs do not
 * take, or too large for a message, is converted. An answer that is passed on
 * to another program is marked, so a FLUJO there does not read it once more,
 * and says the same in its structured form, which some programs prefer.
 */
export async function readFilesOfResult(result: CallToolResult, { isPassedOn }: { isPassedOn: boolean }): Promise<CallToolResult> {
  if (!Array.isArray(result?.content)) return result;
  const read = marksOf(result)?.filesRead ? result : await withFilesRead(result);
  if (!read) return result;
  if (isPassedOn) return read;
  const answer = { ...read };
  delete answer.structuredContent;
  return answer;
}
