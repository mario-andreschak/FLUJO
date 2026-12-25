import type { A2AAgentCard, A2AFile } from '@/shared/types/a2a';
import type { FileLeftOut } from '@/shared/types/chat';
import type { ModelMediaPart } from '@/shared/types/model/media';
import { transcribeChatAudio } from '@/backend/services/chatAttachments/audioTranscript';
import { currentChatAttachmentLimits } from '@/backend/services/chatAttachments/limits';
import { composerFileName, isTranscriptPart } from '@/backend/services/chatAttachments/modelInput';
import { cachedPdfText } from '@/backend/services/chatAttachments/pdfTextCache';
import { attachedFileName } from '@/backend/services/model/mediaHandoff';
import { extractMediaParts } from '@/backend/services/model/adapters/messageUtils';
import { createLogger } from '@/utils/logger';
import { takesFile } from './versions';

const log = createLogger('backend/services/a2a/chatFiles');

/** One message of a chat for an outside agent: its text, the files that go along, and those that do not. */
export interface A2AMessageContent {
  text: string;
  files: A2AFile[];
  leftOut: FileLeftOut[];
}

/** The kinds of input an agent takes: for the skill that was picked, or for any of its skills. */
export function inputModesOf(card: A2AAgentCard, skillId?: string): string[] {
  const picked = card.skills.find(({ id }) => id === skillId)?.inputModes;
  return picked ?? [...card.defaultInputModes, ...(skillId ? [] : card.skills.flatMap(({ inputModes }) => inputModes ?? []))];
}

const isWebAddress = (uri?: string) => /^https?:/i.test(uri ?? '');

function asFile({ type, url, data, mimeType }: ModelMediaPart, name?: string): A2AFile {
  return {
    ...(name ? { name } : {}),
    mimeType: mimeType ?? `${type}/*`,
    ...(data === undefined ? { uri: url } : { bytes: data }),
  };
}

/** What an agent that does not take the file itself can read of it: the text of a PDF, or what a recording says. */
async function wordsOf({ type, data, mimeType }: ModelMediaPart, name: string): Promise<string | undefined> {
  if (data === undefined) return undefined;
  const bytes = Buffer.from(data, 'base64');
  try {
    if (mimeType === 'application/pdf') {
      const pdf = await cachedPdfText(bytes, await currentChatAttachmentLimits());
      return pdf.hasText ? `[You do not take PDF files. This is ${pdf.cut ? 'the beginning of ' : ''}the text of "${name}":]\n${pdf.text}` : undefined;
    }
    if (type === 'audio') {
      const said = await transcribeChatAudio({ bytes, mimeType: mimeType ?? 'audio/wav', name });
      return said.kind === 'text' ? `[You do not take sound files. This is what "${name}" says:]\n${said.text}` : undefined;
    }
  } catch (error) {
    log.warn('Could not read the text of a file for an outside agent', error);
  }
  return undefined;
}

export async function contentForAgent(content: unknown, modes: readonly string[]): Promise<A2AMessageContent> {
  if (typeof content === 'string') return { text: content.trim(), files: [], leftOut: [] };
  const parts: unknown[] = Array.isArray(content) ? content : [];
  const files: A2AFile[] = [];
  const leftOut: FileLeftOut[] = [];
  const lines: string[] = [];
  for (const [index, part] of parts.entries()) {
    const { text } = part as { text?: unknown };
    if (typeof text === 'string') {
      lines.push(text);
      continue;
    }
    const [media] = extractMediaParts([part]);
    if (!media) continue;
    const labelled = composerFileName(parts[index - 1]);
    const name = attachedFileName(part as Record<string, unknown>) ?? labelled;
    const file = asFile(media, name);
    if ((file.bytes !== undefined || isWebAddress(file.uri)) && takesFile(modes, file)) {
      files.push(file);
      if (!labelled) lines.push(name ? `[Attached file "${name}"]` : `[Attached ${media.type}]`);
      continue;
    }
    const words = isTranscriptPart(parts[index + 1]) ? '' : await wordsOf(media, name ?? media.type);
    if (words === undefined) {
      leftOut.push({ type: media.type, ...(name ? { name } : {}) });
      lines.push(`[${name ? `"${name}"` : `An attached ${media.type}`} was not sent, because you do not take files of this kind.]`);
    } else if (words) lines.push(words);
  }
  return { text: lines.filter(Boolean).join('\n').trim(), files, leftOut };
}
