'use client';

import DownloadRounded from '@mui/icons-material/DownloadRounded';
import { IconButton } from '@mui/material';
import { useState } from 'react';
import { backWords } from '@/frontend/components/ChangedFiles/backWords';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { chatService } from '@/frontend/services/chat';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { TurnFile } from '@/shared/types/earlierFiles';
import { useUnfold } from '../Steps';
import { Trouble } from '../Trouble';
import type { SavedFile, TalkTarget } from '../types';
import { useDoing } from '../useDoing';
import styles from './Cards.module.css';

const AT_FIRST = 6;

const words: Record<string, TranslationKey | undefined> = {
  A: 'chat.card.file.new', D: 'chat.card.file.deleted', R: 'chat.card.file.moved',
};

/** What the agent made of a file, in one line. The person looks at it or takes it back from here. */
function ChangedFile({ chatId, of: { path, file, status, calls = [], back }, onShow }: {
  chatId: string;
  of: TurnFile;
  onShow: (target: TalkTarget) => void;
}) {
  const { t } = useI18n();
  const { isBusy, problem, run } = useDoing();
  const [notes, setNotes] = useState<string[]>([]);
  const letter = status[0].toUpperCase();
  const isUndone = back !== undefined;
  const show = () => onShow({ kind: 'file', path });
  const bringBack = (whole: string, before: number[]) =>
    run(() => chatService.bringFilesBack(chatId, [whole], before), ({ files }) => setNotes(backWords(files, t)));
  return (
    <li className={styles.changed}>
      <button type="button" className={styles.file} onClick={show}>
        <span className={styles.path}>{t(isUndone ? 'chat.card.file.undone' : words[letter] ?? 'chat.card.file.changed', { file: path })}</span>
      </button>
      {file && (
        <span className={styles.fileButtons}>
          {!isUndone && letter === 'M' && <QuietButton size="small" onClick={show}>{t('chat.card.file.changes')}</QuietButton>}
          {!isUndone && (letter === 'A' || letter === 'R') && (
            <QuietButton size="small" href={withWorkspaceUrl(chatService.fileUrl(chatId, file))} target="_blank" rel="noopener">{t('files.open')}</QuietButton>
          )}
          {!isUndone && calls.length > 0 && (
            <QuietButton size="small" changes disabled={isBusy} onClick={() => void bringBack(file, calls)}>{t('ui.undo')}</QuietButton>
          )}
          {isUndone && <QuietButton size="small" changes disabled={isBusy} onClick={() => void bringBack(file, [back])}>{t('files.keepAfterAll')}</QuietButton>}
        </span>
      )}
      <div role="status" className={styles.fileNotes}>{notes.map(note => <p key={note}>{note}</p>)}</div>
      <Trouble problem={problem} />
    </li>
  );
}

function SavedFiles({ files }: { files: readonly SavedFile[] }) {
  const { t } = useI18n();
  return (
    <ul className={styles.list} aria-label={t('chat.card.savedFiles')}>
      {files.map(({ name, url }) => {
        const address = withWorkspaceUrl(url);
        return (
          <li key={name} className={styles.saved}>
            <a className={styles.file} href={address} target="_blank" rel="noopener">
              <span className={styles.path}>{name}</span>
            </a>
            <IconButton
              component="a"
              href={address}
              download={name}
              aria-label={`${t('chat.card.download')}: ${name}`}
              title={t('chat.card.download')}
            >
              <DownloadRounded />
            </IconButton>
          </li>
        );
      })}
    </ul>
  );
}

/** The files the agent made or changed in this turn, and what it saved with the chat. */
export function FilesCard({ id, chatId, files, saved, onShow }: {
  id: string;
  chatId: string;
  files: readonly TurnFile[];
  saved: readonly SavedFile[];
  onShow: (target: TalkTarget) => void;
}) {
  const { tp } = useI18n();
  const [showsAll, showAll] = useUnfold([id]);
  const shown = showsAll ? files : files.slice(0, AT_FIRST);
  const rest = files.length - shown.length;
  return (
    <div className={styles.files}>
      {shown.length > 0 && (
        <ul className={styles.list} aria-label={tp('chat.talk.filesChanged', files.length)}>
          {shown.map(file => <ChangedFile key={file.path} chatId={chatId} of={file} onShow={onShow} />)}
        </ul>
      )}
      {rest > 0 && <QuietButton onClick={showAll}>{tp('chat.card.moreFiles', rest)}</QuietButton>}
      {saved.length > 0 && <SavedFiles files={saved} />}
    </div>
  );
}
