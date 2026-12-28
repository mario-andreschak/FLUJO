import type { TranslationKey } from '@/frontend/i18n';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { Translator } from '@/frontend/i18n/core';
import type { FileReference } from '@/shared/types/chatPage';
import type { FlujoNoticeKind } from '@/shared/types/flujoNotice';
import { mediaDataUrl, type ModelMediaPart } from '@/shared/types/model/media';
import { COMPACTION_SUMMARY_MARKER } from '@/shared/summaryMarker';
import { withoutHelperNotes } from '@/shared/utils/helperResult';
import { automationMessageOf, type AutomationMessage } from '@/shared/utils/automationMessage';
import type { SavedFile } from './types';

/** FLUJO begins the message of another agent with a line in brackets that tells the AI who wrote it. The person sees the name above. */
const SENDER_LINE = /^\[[^\n]*\]\n/;

function partsOf({ content }: FlujoChatMessage) {
  return Array.isArray(content) ? content : [];
}

function writtenIn(message: FlujoChatMessage): string {
  return typeof message.content === 'string'
    ? message.content
    : partsOf(message).flatMap(part => part.type === 'text' ? [part.text] : []).join('\n\n');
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
  const attached = partsOf(message).flatMap((part): ModelMediaPart[] => {
    if (part.type === 'image_url') {
      return part.image_url?.url ? [{ type: 'image', url: part.image_url.url }] : [];
    }
    if (part.type === 'input_audio') {
      const { data, format } = part.input_audio ?? {};
      return data ? [{ type: 'audio', data, mimeType: `audio/${format ?? 'wav'}` }] : [];
    }
    return [];
  });
  return [...attached, ...(message.media ?? [])];
}

/** The files of a message, the way another message takes them along. */
export function filesOf(message: FlujoChatMessage): FileReference[] {
  return mediaOf(message).flatMap((part, index) => {
    const { name = '', mimeType, resourceUri } = part;
    const href = mediaDataUrl(part);
    return href ? [{ id: `${message.id}:${index}`, uri: resourceUri ?? href, href, name, mimeType }] : [];
  });
}

/** What the tool that keeps a file with the chat says about it. */
export function savedFileOf(result: FlujoChatMessage, chatId?: string): SavedFile | undefined {
  try {
    const { name, uri } = JSON.parse(textOf(result)) as { name?: unknown; uri?: unknown };
    const [, chat, id] = /^flujo:\/\/run\/([^/]+)\/([^/]+)$/.exec(String(uri)) ?? [];
    return typeof name === 'string' && id
      ? { name, url: `/v1/chat/conversations/${encodeURIComponent(chatId ?? chat)}/resources/${encodeURIComponent(id)}/content` }
      : undefined;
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
