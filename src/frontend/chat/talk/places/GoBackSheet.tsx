'use client';

import { useCallback, useEffect, useState } from 'react';
import { MainButton, QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { RestoreMode, RevertPreview } from '../../api';
import type { NewWords } from '../../store';
import { useChatActions } from '../../store/react';
import { textOf } from '../messageContent';
import styles from './Places.module.css';

const modes = [
  ['chat-and-files', 'chat.goBack.chatAndFiles'],
  ['chat-only', 'chat.goBack.onlyChat'],
  ['files-only', 'chat.goBack.onlyFiles'],
] as const satisfies Array<[RestoreMode, TranslationKey]>;

/** What going back does to a file, by what happened to it since. */
const fates: Record<string, TranslationKey | undefined> = { A: 'chat.goBack.fileGoes', D: 'chat.goBack.fileReturns' };

export interface WentBack {
  operationId: string;
  words?: NewWords;
}

interface GoBackSheetProps {
  chatId: string;
  message: FlujoChatMessage;
  isMine: boolean;
  onDone: (done: WentBack) => void;
  onClose: () => void;
}

/** Says what goes and what comes back before anything happens. */
export function GoBackSheet({ chatId, message, isMine, onDone, onClose }: GoBackSheetProps) {
  const { t, tp } = useI18n();
  const { firstToTakeOut, previewGoBack, goBack } = useChatActions();
  const [preview, setPreview] = useState<RevertPreview | 'nothing-behind'>();
  const [chosen, setChosen] = useState<RestoreMode>();
  const [showsChanges, setShowsChanges] = useState(false);
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const fail = useCallback((error: unknown) => setProblem(error instanceof Error ? error.message : String(error)), []);
  const read = useCallback(async () => {
    const first = await firstToTakeOut(chatId, message.id, isMine);
    return first === undefined ? 'nothing-behind' as const : previewGoBack(chatId, first);
  }, [firstToTakeOut, previewGoBack, chatId, message.id, isMine]);
  useEffect(() => { read().then(setPreview, fail); }, [read, fail]);

  const known = preview === 'nothing-behind' ? undefined : preview;
  const mode = chosen ?? (known?.fileRestoreAvailable ? 'chat-and-files' : 'chat-only');
  const start = async () => {
    setBusy(true);
    setProblem(undefined);
    const words = isMine && mode !== 'files-only' ? { text: textOf(message) } : undefined;
    try {
      onDone({ operationId: await goBack(chatId, known!, mode, words), words });
    } catch (error) {
      fail(error);
      setBusy(false);
      read().then(setPreview, () => undefined);
    }
  };

  return (
    <Sheet open title={t('chat.talk.goBack')} onClose={onClose}>
      <div className={styles.sheet}>
        {!preview && !problem && <p role="status">{t('chat.goBack.reading')}</p>}
        {preview === 'nothing-behind' && <p>{t('chat.goBack.nothingBehind')}</p>}
        {known && (
          <>
            {known.fileRestoreAvailable && (
              <fieldset className={styles.choices}>
                <legend>{t('chat.goBack.what')}</legend>
                {modes.map(([value, name]) => (
                  <label key={value} className={styles.choice}>
                    <input type="radio" name="go-back" checked={mode === value} onChange={() => setChosen(value)} />
                    {t(name)}
                  </label>
                ))}
              </fieldset>
            )}
            {mode !== 'files-only' && (
              <p>
                {tp('chat.goBack.messagesGo', known.chatMessageCount)}
                {isMine && ` ${t('chat.goBack.wordsReturn')}`}
              </p>
            )}
            {!known.fileRestoreAvailable && (
              <p>{t(`chat.revert.fileUnavailable.${known.fileRestoreUnavailableReason ?? 'no-snapshotted-file-changes'}`)}</p>
            )}
            {known.fileRestoreAvailable && mode !== 'chat-only' && (
              <>
                <h3>{tp('chat.goBack.files', known.files.length)}</h3>
                <ul className={styles.files}>
                  {known.files.map(({ path, status }) => (
                    <li key={path}>
                      <span className={styles.path}>{path}</span>
                      <span>{t(fates[status[0]] ?? 'chat.goBack.fileAsBefore')}</span>
                    </li>
                  ))}
                </ul>
                {known.diff && (
                  <QuietButton className={styles.changesButton} aria-expanded={showsChanges} onClick={() => setShowsChanges(shown => !shown)}>
                    {t(showsChanges ? 'chat.goBack.hideChanges' : 'chat.goBack.showChanges')}
                  </QuietButton>
                )}
                {showsChanges && <pre className={styles.changes} tabIndex={0}>{known.diff}</pre>}
                {showsChanges && known.truncated && <p>{t('chat.goBack.moreChanges')}</p>}
              </>
            )}
            <p className={styles.note}>{t('chat.goBack.onlyFilesHere')}</p>
          </>
        )}
        {problem && <p className={styles.problem} role="alert">{t('chat.card.didNotWork', { problem })}</p>}
        <div className={styles.buttons}>
          {known && <MainButton disabled={isBusy} onClick={() => void start()}>{t('chat.goBack.start')}</MainButton>}
          <QuietButton onClick={onClose}>{t('chat.card.cancel')}</QuietButton>
        </div>
      </div>
    </Sheet>
  );
}
