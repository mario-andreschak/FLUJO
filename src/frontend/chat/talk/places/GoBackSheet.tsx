'use client';

import { useCallback, useEffect, useState } from 'react';
import { FileLines } from '@/frontend/components/ChangedFiles/FileLines';
import { Loaded } from '@/frontend/components/shared/Loaded';
import { ButtonRow, Fold, LongList, MainButton, QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import type { TranslationKey, Translator } from '@/frontend/i18n';
import { chatService } from '@/frontend/services/chat';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { FileChange } from '@/shared/types/earlierFiles';
import type { RestoreMode, RevertPreview } from '../../api';
import { isAtWork, problemId } from '../../store';
import { useChatActions, useChatStore } from '../../store/react';
import { filesOf, textOf } from '../messageContent';
import { Trouble } from '../Trouble';
import { useDoing } from '../useDoing';
import styles from './Places.module.css';
import cards from '../cards/Cards.module.css';

const modes = [
  ['chat-and-files', 'chat.goBack.chatAndFiles'],
  ['chat-only', 'chat.goBack.onlyChat'],
  ['files-only', 'chat.goBack.onlyFiles'],
] as const satisfies Array<[RestoreMode, TranslationKey]>;

const fates: Partial<Record<FileChange['kind'], TranslationKey>> = { new: 'chat.goBack.fileGoes', deleted: 'chat.goBack.fileReturns' };

/** What going back does to a file. What somebody else made of it since stays. */
function fateOf({ kind, from, canComeBack, isChangedSince, isUnsure }: FileChange, t: Translator): string {
  if (isUnsure) return t('chat.goBack.fileUnsure');
  if (!canComeBack) return t('chat.goBack.fileLost');
  if (isChangedSince) return t(kind === 'new' ? 'chat.goBack.fileStays' : 'chat.goBack.fileBeside');
  return from ? t('chat.goBack.fileMoves', { path: from }) : t(fates[kind] ?? 'chat.goBack.fileAsBefore');
}

/** What going back undoes in one file. */
function Differences({ chatId, messageId, path }: { chatId: string; messageId: string; path: string }) {
  const { t } = useI18n();
  const reading = useReading(path, asked => chatService.previewRevertOfFile(chatId, messageId, asked));
  return <Loaded from={reading} failed={t('chat.details.notRead')}>{lines => <FileLines of={lines} />}</Loaded>;
}

/** What goes and what comes back. */
function Preview({ chatId, preview, mode, isMine, onMode }: {
  chatId: string;
  preview: RevertPreview;
  mode: RestoreMode;
  isMine: boolean;
  onMode: (mode: RestoreMode) => void;
}) {
  const { t, tp, formatList } = useI18n();
  const { messageId, files, isElsewhere, seen } = preview;
  const hasFiles = files.length > 0;
  const goes = [
    ...(seen.own ? [tp('chat.goBack.own', seen.own)] : []),
    ...(seen.others ? [tp('chat.goBack.others', seen.others)] : []),
    ...(seen.answers ? [tp('chat.goBack.answers', seen.answers)] : []),
    ...(seen.steps ? [tp('chat.talk.stepCount', seen.steps)] : []),
  ];
  return (
    <>
      {hasFiles && (
        <fieldset className={cards.choices}>
          <legend>{t('chat.goBack.what')}</legend>
          {modes.map(([value, name]) => (
            <label key={value} className={cards.choice}>
              <input type="radio" name="go-back" checked={mode === value} onChange={() => onMode(value)} />
              {t(name)}
            </label>
          ))}
        </fieldset>
      )}
      {mode !== 'files-only' && (
        <p>
          {goes.length > 0 && t('chat.goBack.goes', { what: formatList(goes) })}
          {isMine && ` ${t('chat.goBack.wordsReturn')}`}
        </p>
      )}
      {!hasFiles && <p>{t('chat.goBack.noFiles')}</p>}
      {hasFiles && mode !== 'chat-only' && (
        <>
          <h3>{tp('chat.goBack.files', files.length)}</h3>
          <div className={styles.files}>
            <LongList items={files} itemKey={file => file.path} label={tp('chat.goBack.files', files.length)}>
              {file => (
                <Fold title={<span className={styles.fileLine}><span className={styles.path}>{file.shown}</span><span>{fateOf(file, t)}</span></span>}>
                  <Differences chatId={chatId} messageId={messageId} path={file.path} />
                </Fold>
              )}
            </LongList>
          </div>
        </>
      )}
      {isElsewhere && <p className={styles.note}>{t('files.elsewhere')}</p>}
      <p className={styles.note}>{t('chat.goBack.onlyFilesHere')}</p>
    </>
  );
}

interface GoBackSheetProps {
  chatId: string;
  message: FlujoChatMessage;
  isMine: boolean;
  onDone: () => void;
  onClose: () => void;
}

/** Says what goes and what comes back before anything happens. An agent that still works is stopped first. */
export function GoBackSheet({ chatId, message, isMine, onDone, onClose }: GoBackSheetProps) {
  const { t } = useI18n();
  const { firstToTakeOut, previewGoBack, goBack, stopChat } = useChatActions();
  const isWorking = useChatStore(state => isAtWork(state, chatId));
  const notStopped = useChatStore(state => state.problems.get(problemId('stop', chatId)));
  const [wasStopped, setStopped] = useState(false);
  const [preview, setPreview] = useState<RevertPreview | 'nothing-behind'>();
  const [chosen, setChosen] = useState<RestoreMode>();
  const { problem: notRead, run: look } = useDoing();
  const { isBusy, problem, run, cancel } = useDoing();

  const read = useCallback(() => look(async () => {
    const first = await firstToTakeOut(chatId, message.id, isMine);
    return first === undefined ? 'nothing-behind' as const : previewGoBack(chatId, first);
  }, setPreview), [look, firstToTakeOut, previewGoBack, chatId, message.id, isMine]);
  useEffect(() => { if (!isWorking) void read(); }, [isWorking, read]);

  const known = isWorking || preview === 'nothing-behind' ? undefined : preview;
  const mode = chosen ?? (known?.files.length ? 'chat-and-files' : 'chat-only');
  const start = () => {
    const words = isMine && mode !== 'files-only' ? { text: textOf(message), files: filesOf(message), skills: message.skills } : undefined;
    void run(async waiting => {
      try {
        await goBack(chatId, known!, mode, words, waiting);
      } catch (error) {
        if (!waiting.signal.aborted) void read();
        throw error;
      }
    }, onDone);
  };
  const close = () => {
    cancel();
    onClose();
  };
  const stop = () => {
    setStopped(true);
    void stopChat(chatId).then(() => setStopped(false));
  };

  return (
    <Sheet open title={t('chat.talk.goBack')} onClose={close}>
      <div className={styles.sheet}>
        {isWorking && <p>{t('chat.goBack.stillWorking')}</p>}
        {isWorking && <Trouble problem={notStopped} />}
        {!isWorking && !preview && !notRead && <p role="status">{t('chat.goBack.reading')}</p>}
        {!isWorking && preview === 'nothing-behind' && <p>{t('chat.goBack.nothingBehind')}</p>}
        {known && <Preview chatId={chatId} preview={known} mode={mode} isMine={isMine} onMode={setChosen} />}
        {!isWorking && <Trouble problem={notRead} onAgain={() => void read()} />}
        <Trouble problem={problem} />
        <ButtonRow className={styles.buttons}>
          {isWorking && <MainButton disabled={wasStopped} onClick={stop}>{t('chat.goBack.stopFirst')}</MainButton>}
          {known && <MainButton disabled={isBusy} onClick={start}>{t('chat.goBack.start')}</MainButton>}
          <QuietButton onClick={close}>{t('chat.card.cancel')}</QuietButton>
        </ButtonRow>
      </div>
    </Sheet>
  );
}
