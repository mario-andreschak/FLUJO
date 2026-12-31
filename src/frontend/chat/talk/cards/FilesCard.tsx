'use client';

import DownloadRounded from '@mui/icons-material/DownloadRounded';
import { IconButton } from '@mui/material';
import { useRef, useState } from 'react';
import { classifyAttachment } from '@/shared/chatAttachments/formats';
import { backWords } from '@/frontend/components/ChangedFiles/backWords';
import { LongList, QuietButton, Said } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useFocusNext } from '@/frontend/hooks/useFocusNext';
import type { TranslationKey } from '@/frontend/i18n';
import { chatService } from '@/frontend/services/chat';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { BroughtBackFiles, ChangedFileInTalk, TurnFile } from '@/shared/types/earlierFiles';
import { isAllBack } from '@/shared/utils/changedFilesInTalk';
import { useUnfold } from '../Steps';
import { Trouble } from '../Trouble';
import type { SavedFile, TalkTarget } from '../types';
import { useDoing } from '../useDoing';
import { AskCard } from './Card';
import styles from './Cards.module.css';

const AT_FIRST = 6;

const words: Record<string, TranslationKey | undefined> = {
  A: 'chat.card.file.new', D: 'chat.card.file.deleted', R: 'chat.card.file.moved',
};

/**
 * Takes changes back, and that back in turn. The button for it only gets other words then, and nothing switches it
 * off: whoever works with the keyboard stays where they are. The other words are there before FLUJO is through with all
 * of the files, so a click on them waits its turn. The same click again changes nothing.
 * What stays as it is gets a sentence until the talk says something else about that file.
 */
function useWayBack(chatId: string, files: readonly Pick<TurnFile, 'file' | 'back'>[]) {
  const { t } = useI18n();
  const { problem, run } = useDoing();
  const [button, focusButton] = useFocusNext();
  const marks = new Map(files.map(({ file, back }) => [file, back]));
  const [told, setTold] = useState<BroughtBackFiles & { calls: readonly number[]; marks: typeof marks }>();
  const last = useRef<{ wish: string; done: Promise<void> }>(undefined);
  const bringBack = (calls: readonly number[], { paths, again, onBack }: { paths?: string[]; again?: number; onBack?: () => void } = {}) => {
    const wish = JSON.stringify([calls, paths]);
    const before = last.current;
    if (before?.wish === wish) return;
    const bring = () => run(() => chatService.bringFilesBack(chatId, paths, calls, again), (answer) => {
      setTold({ ...answer, calls, marks });
      if (answer.files.every(({ outcome }) => outcome === 'back')) onBack?.();
    });
    const mine = { wish, done: before ? before.done.then(bring) : bring() };
    last.current = mine;
    void mine.done.then(() => { if (last.current === mine) last.current = undefined; });
  };
  const left = told?.files.filter(({ path }) => marks.get(path) === told.marks.get(path)) ?? [];
  const notes = backWords(left, t);
  const unsure = left.flatMap(({ path, outcome }) => outcome === 'unsure' ? [path] : []);
  return {
    button,
    bringBack,
    said: (
      <>
        <div role="status" className={styles.fileNotes}>
          {notes.length > 0 && <LongList items={notes} itemKey={note => note} first={AT_FIRST}>{note => <p>{note}</p>}</LongList>}
        </div>
        <Trouble problem={problem} />
      </>
    ),
    anyway: told && unsure.length > 0 && (
      <QuietButton changes onClick={() => bringBack(told.calls, { paths: unsure, again: told.id, onBack: focusButton })}>{t('files.undoAnyway')}</QuietButton>
    ),
  };
}

/** What the agent made of a file, in one line. The person looks at it or takes it back from here. */
function ChangedFile({ chatId, of, onShow, onSay }: {
  chatId: string;
  of: TurnFile;
  onShow: (target: TalkTarget) => void;
  onSay: (words: string) => void;
}) {
  const { t } = useI18n();
  const { button, bringBack, said, anyway } = useWayBack(chatId, [of]);
  const { path, from, file, status, calls = [], back } = of;
  const letter = status[0].toUpperCase();
  const isUndone = back !== undefined;
  const undone = t('chat.card.file.undone', { file: path });
  const done = from ? t('chat.card.file.movedFrom', { from, file: path }) : t(words[letter] ?? 'chat.card.file.changed', { file: path });
  const canShow = letter === 'M' && classifyAttachment(path).family === 'text';
  const show = () => onShow({ kind: 'file', path: file ?? path });
  const named = (label: string) => ({ children: label, 'aria-label': `${label}: ${path}`, size: 'small' as const });
  return (
    <li className={styles.changed}>
      <button type="button" className={styles.file} onClick={show}>
        <span className={styles.path}>{isUndone ? undone : done}</span>
      </button>
      {file && (
        <span className={styles.fileButtons}>
          {!isUndone && canShow && <QuietButton {...named(t('chat.card.file.changes'))} onClick={show} />}
          {!isUndone && !canShow && letter !== 'D' && (
            <QuietButton {...named(t('files.open'))} href={withWorkspaceUrl(chatService.fileUrl(chatId, file))} target="_blank" rel="noopener" />
          )}
          {(isUndone || calls.length > 0) && (
            <QuietButton
              {...named(t(isUndone ? 'ui.redo' : 'ui.undo'))}
              ref={button}
              changes
              onClick={() => bringBack(isUndone ? [back] : calls, { paths: [file], onBack: () => onSay(isUndone ? done : undone) })}
            />
          )}
        </span>
      )}
      {said}
      {anyway}
    </li>
  );
}

/** Takes back everything the turn changed, and that back in turn. */
function AllFiles({ chatId, files }: { chatId: string; files: readonly TurnFile[] }) {
  const { t } = useI18n();
  const known = files.filter(({ file, calls }) => file && calls);
  const { button, bringBack, said, anyway } = useWayBack(chatId, known);
  if (known.length < 2) return null;
  const isUndone = isAllBack(known);
  const calls = new Set(known.flatMap(({ calls: made, back }) => isUndone ? back ?? [] : made!));
  return (
    <>
      <QuietButton ref={button} changes onClick={() => bringBack([...calls])}>{t(isUndone ? 'files.redoAll' : 'files.undoAll')}</QuietButton>
      {said}
      {anyway}
    </>
  );
}

/** The files from an earlier answer stay as they are until the person takes them back here. */
export function AnswerAgainFiles({ chatId, files }: { chatId: string; files: readonly ChangedFileInTalk[] }) {
  const { t } = useI18n();
  const known = files.filter((file): file is ChangedFileInTalk & { call: number } => file.call !== undefined);
  const { button, bringBack, said, anyway } = useWayBack(chatId, known);
  if (!known.length) return null;
  const isUndone = isAllBack(known);
  const calls = new Set<number>(known.flatMap(({ call, back }) => {
    const chosen = isUndone ? back : back === undefined ? call : undefined;
    return chosen === undefined ? [] : [chosen];
  }));
  return (
    <AskCard
      tone="quiet"
      title={t(isUndone ? 'chat.card.answerAgainFilesUndone' : 'chat.card.answerAgainFiles')}
      buttons={(
        <>
          <QuietButton ref={button} changes onClick={() => bringBack([...calls])}>{t(isUndone ? 'ui.redo' : 'ui.undo')}</QuietButton>
          {anyway}
        </>
      )}
    >
      {said}
    </AskCard>
  );
}

function SavedFiles({ chatId, files }: { chatId: string; files: readonly SavedFile[] }) {
  const { t } = useI18n();
  return (
    <ul className={styles.list} aria-label={t('chat.card.savedFiles')}>
      {files.map(({ name, id, chat }) => {
        const address = chatService.runResourceUrl(chatId, id, chat);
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
  const [said, setSaid] = useState<string>();
  const count = files.reduce((sum, { others }) => sum + 1 + (others?.count ?? 0), 0);
  const isLong = count > files.length;
  const shown = showsAll && !isLong ? files : files.slice(0, AT_FIRST);
  const rest = count - shown.length;
  return (
    <div className={styles.files}>
      {shown.length > 0 && (
        <ul className={styles.list} aria-label={tp('chat.talk.filesChanged', count)}>
          {shown.map(file => <ChangedFile key={file.path} chatId={chatId} of={file} onShow={onShow} onSay={setSaid} />)}
        </ul>
      )}
      <div className={styles.allFiles}>
        {rest > 0 && <QuietButton onClick={isLong ? () => onShow({ kind: 'files' }) : showAll}>{tp('chat.card.moreFiles', rest)}</QuietButton>}
        <AllFiles chatId={chatId} files={files} />
      </div>
      <Said>{said}</Said>
      {saved.length > 0 && <SavedFiles chatId={chatId} files={saved} />}
    </div>
  );
}
