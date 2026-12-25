import type { PluralTranslationKey, TranslationKey, TranslationValues } from '@/frontend/i18n';
import { formatBytes } from '@/shared/chatAttachments/formats';
import { isNameOnlyNote, type AttachmentNote } from '@/shared/chatAttachments/limits';
import type { Attachment } from '@/shared/chatAttachments/apiContent';

type Translate = (key: TranslationKey, values?: TranslationValues) => string;
type TranslatePlural = (key: PluralTranslationKey, count: number, values?: TranslationValues) => string;

function count(note: AttachmentNote, name: string): number {
  const value = Number(note.values?.[name]);
  return Number.isFinite(value) ? value : 0;
}

/** The short line under a chip's file name: what is sent for this file (#1224). */
export function attachmentStatusText(attachment: Pick<Attachment, 'note' | 'stored'>, t: Translate, tp: TranslatePlural, formatNumber: (value: number) => string): string | undefined {
  const { note, stored } = attachment;
  if (!note) return undefined;
  let text: string;
  switch (note.code) {
    case 'text': text = t('chat.attachments.text'); break;
    case 'text-extracted': text = t('chat.attachments.textExtracted'); break;
    case 'archive': text = tp('chat.attachments.archive', count(note, 'files')); break;
    case 'pdf': text = tp('chat.attachments.pdf', count(note, 'pages')); break;
    case 'pdf-no-text': text = t('chat.attachments.pdfNoText'); break;
    case 'pdf-as-text': text = t('chat.attachments.pdfAsText'); break;
    case 'image': text = t('chat.attachments.image'); break;
    case 'image-converted': text = t('chat.attachments.imageConverted'); break;
    case 'image-reduced': text = t('chat.attachments.imageReduced'); break;
    case 'image-original': text = t('chat.attachments.imageOriginal'); break;
    case 'audio': text = t('chat.attachments.audio'); break;
    case 'video': text = t('chat.attachments.video'); break;
    case 'legacy-office': text = t('chat.attachments.legacyOffice'); break;
    case 'too-large': text = t('chat.attachments.tooLarge'); break;
    case 'too-large-to-send': text = t('chat.attachments.tooLargeToSend', { limit: formatBytes(count(note, 'limit')) }); break;
    case 'disk-full': text = t('chat.attachments.diskFull', { free: formatBytes(count(note, 'free')) }); break;
    case 'failed': text = note.values?.reason === 'password' ? t('chat.attachments.password') : t('chat.attachments.failed'); break;
    case 'name-only':
    default: text = t('chat.attachments.nameOnly');
  }
  if (isNameOnlyNote(note)) return `${text} · ${t(stored ? 'chat.attachments.fileKept' : 'chat.attachments.onlyName')}`;
  const parts = [text];
  if (note.shortened) {
    const kept = formatNumber(note.shortened.kept);
    parts.push(t(stored ? 'chat.attachments.textKept' : 'chat.attachments.textCut', { kept }));
    if (note.values?.free !== undefined) parts.push(t('chat.attachments.diskFull', { free: formatBytes(count(note, 'free')) }));
  }
  if (note.incomplete) parts.push(t('chat.attachments.partMissing'));
  return parts.join(' · ');
}
