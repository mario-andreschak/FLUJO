import { useState, type ClipboardEvent } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import type { DraftFile } from '../store';
import { useChatActions } from '../store/react';
import { filesOf, isPastedText, useDroppedFiles, type GivenFiles } from './givenFiles';
import type { BoxTextState } from './useBoxText';
import { isHigherThan } from './writing';

interface Options {
  box: string;
  boxText: BoxTextState;
  onRemark: (remark: TranslationKey | undefined) => void;
}

/** Every way files come into the box, and a text that is too long for it. */
export function useAddedFiles({ box, boxText: { comeBack, insert, room }, onRemark }: Options) {
  const { t, tp } = useI18n();
  const store = useChatActions();
  const [announcement, announce] = useState('');
  const nameOfPastedText = `${t('chat.box.pastedText')}.txt`;

  const add = ({ files, hasFolder }: GivenFiles) => {
    onRemark(hasFolder ? 'chat.box.foldersNotTaken' : undefined);
    if (!files.length) return;
    store.addDraftFiles(box, files);
    announce(tp('chat.box.filesAdded', files.length));
  };
  const addFiles = (files: File[]) => add({ files, hasFolder: false });
  const isDropping = useDroppedFiles(given => {
    add(given);
    comeBack();
  });

  return {
    addFiles,
    isDropping,
    announcement,
    nameOfPastedText,
    paste(event: ClipboardEvent) {
      const data = event.clipboardData;
      const words = data.getData('text/plain');
      if (!isPastedText(data)) add(filesOf(data));
      else if (isHigherThan(words, room())) addFiles([new File([words], nameOfPastedText, { type: 'text/plain' })]);
      else return;
      event.preventDefault();
    },
    async putIntoText(file: DraftFile) {
      const bytes = await store.readDraftFile(file.id);
      if (!bytes) return;
      insert(await bytes.text());
      store.removeDraftFile(box, file.id);
    },
  };
}
