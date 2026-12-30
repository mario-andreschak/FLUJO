import type { TranslationKey } from '@/frontend/i18n';
import type { ApiContentPart } from '@/shared/chatAttachments/apiContent';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { Translator } from '@/frontend/i18n/core';
import type { FileReference } from '@/shared/types/chatPage';
import type { FlujoNoticeKind } from '@/shared/types/flujoNotice';
import { mediaDataUrl, mediaTypeFromMime, type ModelMediaPart } from '@/shared/types/model/media';
import { COMPACTION_SUMMARY_MARKER } from '@/shared/summaryMarker';
import { withoutHelperNotes } from '@/shared/utils/helperResult';
import { automationMessageOf, type AutomationMessage } from '@/shared/utils/automationMessage';
import type { SavedFile } from './types';

/** FLUJO begins the message of another agent with a line in brackets that tells the AI who wrote it. The person sees the name above. */
const SENDER_LINE = /^\[[^\n]*\]\n/;

const ATTACHED_NOTE = /^\[Attached file "([^\n"]+)"[^\n]*\]$/;
const DATA_MIME = /^data:([^;,]+)[;,]/;
const RUN_URI = /^flujo:\/\/run\/([^/]+)\/([^/]+)$/;

type StoredContentPart =
  | ApiContentPart
  | { type: 'input_image'; image_url?: string | { url?: string } }
  | {
      type: 'input_file';
      file?: { file_data?: string; file_url?: string; url?: string; filename?: string; mime_type?: string };
      file_data?: string;
      file_url?: string;
      url?: string;
      filename?: string;
      mime_type?: string;
    };

function partsOf({ content }: FlujoChatMessage): readonly StoredContentPart[] {
  return Array.isArray(content) ? (content as readonly StoredContentPart[]) : [];
}

function noteNameOf(part: StoredContentPart | undefined): string | undefined {
  return part?.type === 'text' ? ATTACHED_NOTE.exec(part.text)?.[1] : undefined;
}

function resourceAddressOf(rawUrl: string | undefined): { url?: string; resourceUri?: string } {
  if (!rawUrl) return {};
  const [, chat, id] = RUN_URI.exec(rawUrl) ?? [];
  return id
    ? {
        url: `/v1/chat/conversations/${encodeURIComponent(chat)}/resources/${encodeURIComponent(id)}/content`,
        resourceUri: rawUrl,
      }
    : { url: rawUrl };
}

function attachedPart(part: StoredContentPart | undefined, notedName?: string): ModelMediaPart | undefined {
  if (!part) return undefined;
  const withMeta = (base: ModelMediaPart, rawUrl?: string, explicitName?: string, explicitMime?: string): ModelMediaPart => {
    const name = explicitName || notedName;
    const mimeType = explicitMime || (rawUrl ? DATA_MIME.exec(rawUrl)?.[1] : undefined) || base.mimeType;
    return {
      ...base,
      ...resourceAddressOf(rawUrl),
      ...(name ? { name } : {}),
      ...(mimeType ? { mimeType } : {}),
    };
  };
  if (part.type === 'image_url' || part.type === 'input_image') {
    const rawUrl = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url;
    return rawUrl ? withMeta({ type: 'image' }, rawUrl) : undefined;
  }
  if (part.type === 'input_audio') {
    const { data, format } = part.input_audio ?? {};
    const mimeType = format === 'mp3' ? 'audio/mpeg' : `audio/${format ?? 'wav'}`;
    return data ? withMeta({ type: 'audio', data, mimeType }) : undefined;
  }
  if (part.type === 'audio_url') {
    const { url, mime_type } = part.audio_url ?? {};
    return url ? withMeta({ type: 'audio' }, url, undefined, mime_type) : undefined;
  }
  if (part.type === 'video_url') {
    const { url, mime_type } = part.video_url ?? {};
    return url ? withMeta({ type: 'video' }, url, undefined, mime_type) : undefined;
  }
  if (part.type === 'file' || part.type === 'input_file') {
    const file = (part.file && typeof part.file === 'object' ? part.file : part) as {
      file_data?: string; file_url?: string; url?: string; filename?: string; mime_type?: string;
    };
    const rawUrl = file.file_data ?? file.file_url ?? file.url;
    const mimeType = file.mime_type || (rawUrl ? DATA_MIME.exec(rawUrl)?.[1] : undefined);
    return rawUrl ? withMeta({ type: mediaTypeFromMime(mimeType) }, rawUrl, file.filename, mimeType) : undefined;
  }
  return undefined;
}

function writtenIn(message: FlujoChatMessage): string {
  if (message.written !== undefined) return message.written;
  if (typeof message.content === 'string') return message.content;
  const parts = partsOf(message);
  return parts.flatMap((part, index) => {
    if (part.type !== 'text') return [];
    if (noteNameOf(part) !== undefined && attachedPart(parts[index + 1]) !== undefined) return [];
    return [part.text];
  }).join('\n\n');
}

/** What an automation told the AI at its start, or while it worked. */
export function byAutomation(message: FlujoChatMessage): AutomationMessage | undefined {
  return message.role === 'user' ? automationMessageOf(writtenIn(message)) : undefined;
}

/** Older messages of a team hold only the words for the AI. These ends of them were never meant for the person. */
const WORDS_FOR_AI = /(?:\n\nWrite the final answer for the person from this\.| To go on (?:at once|without that machine), team_member \{teamId|\n\nAnswer with team_message \(teamId )[\s\S]*$/;

export function textOf(message: FlujoChatMessage): string {
  const text = byAutomation(message)?.told ?? writtenIn(message);
  if (message.agentMessage) return message.agentMessage.shown ?? text.replace(SENDER_LINE, '').replace(WORDS_FOR_AI, '');
  return message.role === 'assistant' ? withoutHelperNotes(text) : text;
}

/** Pictures, sound, videos and files of a message, attached or made by the AI. */
export function mediaOf(message: FlujoChatMessage): ModelMediaPart[] {
  const parts = message.written !== undefined && message.media?.length ? [] : partsOf(message);
  const attached = parts.flatMap((part, index) => {
    const media = attachedPart(part, noteNameOf(parts[index - 1]));
    return media ? [media] : [];
  });
  return [...attached, ...(message.media ?? [])];
}

const MEDIA_MIME: Partial<Record<ModelMediaPart['type'], string>> = {
  image: 'image/*',
  audio: 'audio/*',
  video: 'video/*',
};

/** The files of a message, the way another message takes them along. */
export function filesOf(message: FlujoChatMessage): FileReference[] {
  return mediaOf(message).flatMap((part, index) => {
    const { name = '', mimeType = MEDIA_MIME[part.type], resourceUri } = part;
    const href = mediaDataUrl(part);
    const uri = resourceUri ?? (href && /^https?:\/\//i.test(href) ? undefined : href);
    return href
      ? [{
          id: `${message.id}:${index}`,
          ...(uri ? { uri } : {}),
          href,
          name,
          ...(mimeType ? { mimeType } : {}),
        }]
      : [];
  });
}

/** What the tool that keeps a file with the chat says about it. */
export function savedFileOf(result: FlujoChatMessage): SavedFile | undefined {
  try {
    const { name, uri } = JSON.parse(textOf(result)) as { name?: unknown; uri?: unknown };
    const [, chat, id] = RUN_URI.exec(String(uri)) ?? [];
    return typeof name === 'string' && id ? { name, id, chat } : undefined;
  } catch {
    return undefined;
  }
}

export function isSummary(message: FlujoChatMessage): boolean {
  return textOf(message).startsWith(COMPACTION_SUMMARY_MARKER);
}

/** What FLUJO told the AI on its own. The words for the AI are not for people. */
const notes: Partial<Record<FlujoNoticeKind, TranslationKey>> = {
  repeat_hint: 'chat.messages.note.repeat_hint',
  unattended_nudge: 'chat.messages.note.unattended_nudge',
  turn_limit: 'chat.messages.note.turn_limit',
  run_limit: 'chat.messages.note.run_limit',
};

export function noteOf({ flujoNotice }: FlujoChatMessage): TranslationKey | undefined {
  return flujoNotice && notes[flujoNotice];
}

/** The files of the question that did not go to the outside agent that answers. */
function leftOutWords({ filesLeftOut }: FlujoChatMessage, t: Translator): string | undefined {
  return filesLeftOut?.length
    ? t('chat.messages.filesLeftOut', { files: filesLeftOut.map(({ name, type }) => name ?? t(`chat.messages.unnamed.${type}`)).join(', ') })
    : undefined;
}

/** What stopped an answer early, left it empty or was missing for it. */
export function remarkOf(message: FlujoChatMessage, t: Translator): string | undefined {
  if (message.cutOff) return t('chat.messages.cutOffLength');
  if (message.noAnswer) return t('chat.messages.noAnswer');
  if (message.toolsLeftOut) return t('chat.messages.toolsLeftOutMediaModel');
  return leftOutWords(message, t);
}

export function saysSomething(message: FlujoChatMessage): boolean {
  return textOf(message).trim() !== '' || mediaOf(message).length > 0 || remarkOf(message, (key) => key) !== undefined;
}
