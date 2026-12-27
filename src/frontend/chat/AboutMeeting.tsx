'use client';

import { useRef } from 'react';
import AttachFileRounded from '@mui/icons-material/AttachFileRounded';
import { Field, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { isTouchDevice } from '@/frontend/utils/keyboard';
import { Files } from './box/Files';
import { filesOf, isPastedText } from './box/givenFiles';
import { NEW_CHAT, type DraftFile } from './store';
import { useChatActions, useChatStore } from './store/react';
import styles from './Start.module.css';

/** What a new meeting is about. It is the text of the message box of Start, so nothing is lost on the way between them. */
export function AboutMeeting() {
  const { t } = useI18n();
  const { addDraftFiles, changeDraft, getState, readDraftFile, removeDraftFile } = useChatActions();
  const { text = '', files = [] } = useChatStore(({ drafts }) => drafts.get(NEW_CHAT)) ?? {};
  const picker = useRef<HTMLInputElement>(null);
  const add = (added: File[]) => { if (added.length) addDraftFiles(NEW_CHAT, added); };
  const putIntoText = async ({ id }: DraftFile) => {
    const bytes = await readDraftFile(id);
    if (!bytes) return;
    const words = await bytes.text();
    const now = getState().drafts.get(NEW_CHAT);
    if (!now?.files.some(file => file.id === id)) return;
    changeDraft(NEW_CHAT, { text: [now.text, words].filter(Boolean).join('\n') });
    removeDraftFile(NEW_CHAT, id);
  };
  return (
    <div className={styles.about}>
      <Field
        multiline
        minRows={4}
        maxRows={14}
        autoFocus={!isTouchDevice()}
        label={t('chat.meeting.about')}
        placeholder={t('chat.meeting.aboutExample')}
        value={text}
        onChange={event => changeDraft(NEW_CHAT, { text: event.target.value })}
        onPaste={event => {
          const { files: given } = filesOf(event.clipboardData);
          if (isPastedText(event.clipboardData) || !given.length) return;
          event.preventDefault();
          add(given);
        }}
      />
      <Files
        box={NEW_CHAT}
        files={files}
        nameOfPastedText={`${t('chat.box.pastedText')}.txt`}
        onIntoText={file => void putIntoText(file)}
        onRemoved={() => picker.current?.parentElement?.querySelector('textarea')?.focus()}
      />
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        onChange={({ currentTarget }) => {
          add([...currentTarget.files ?? []]);
          currentTarget.value = '';
        }}
      />
      <QuietButton startIcon={<AttachFileRounded />} onClick={() => picker.current?.click()}>{t('chat.box.addFiles')}</QuietButton>
    </div>
  );
}
