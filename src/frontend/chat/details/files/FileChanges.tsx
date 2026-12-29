'use client';

import { useCallback, useState } from 'react';
import { backWords } from '@/frontend/components/ChangedFiles/backWords';
import { Counts } from '@/frontend/components/ChangedFiles/Counts';
import { FileLines } from '@/frontend/components/ChangedFiles/FileLines';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatService } from '@/frontend/services/chat';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { BroughtBackFiles, FileAsBefore, FileChange, FileStep } from '@/shared/types/earlierFiles';
import { Buttons, Quiet, Section, Trouble, Waiting } from '../pieces';
import type { ItemProps } from '../types';
import { useDoing } from '../useDoing';
import { fileName } from './changes';
import { useChangesOf, useServerCopy } from '../useServerCopy';
import styles from './Files.module.css';

interface FileOfChat {
  file?: FileChange;
  /** It differs no more. */
  asBefore?: FileAsBefore;
  steps: FileStep[];
}

/** What of a file a person wants to know before they take changes back. */
function Notes({ of: { canComeBack, isChangedSince, isUnsure, isOutOfReach } }: { of: FileChange }) {
  const { t } = useI18n();
  if (isOutOfReach) return <Quiet>{t('files.outOfReach')}</Quiet>;
  return (
    <>
      {isChangedSince && <Quiet>{t('files.changedSince')}</Quiet>}
      {isUnsure && <Quiet>{t('files.unsure')}</Quiet>}
      {!canComeBack && <Quiet>{t('files.lost')}</Quiet>}
    </>
  );
}

/** What every step of the work changed in one file, newest first, and the way back. */
export default function FileChanges({ chatId, id }: ItemProps) {
  const { t, formatDayAndTime } = useI18n();
  const read = useCallback(async (): Promise<FileOfChat> => {
    const { files, asBefore } = await chatService.getChangedFiles(chatId);
    const isIt = ({ path, shown }: Pick<FileChange, 'path' | 'shown'>) => path === id || shown === id;
    const file = files.find(isIt);
    return { file, asBefore: asBefore.find(isIt), steps: file && !file.isOutOfReach ? await chatService.getStepsOfFile(chatId, file.path) : [] };
  }, [chatId, id]);
  const copy = useServerCopy(read, useChangesOf(chatId, 'files'));
  const { isBusy, problem, start } = useDoing();
  const [undone, setUndone] = useState<BroughtBackFiles>();
  const { file, asBefore, steps } = copy.value ?? { steps: [] };
  if (file && undone?.files.some(({ outcome }) => outcome === 'back')) setUndone(undefined);
  const shown = file?.shown ?? asBefore?.shown ?? id;
  const target = file?.path ?? asBefore?.path;
  const redo = !file ? asBefore?.back ?? (undone?.files.some(({ outcome }) => outcome === 'back') ? undone.id : undefined) : undefined;
  const isBack = redo !== undefined;

  const bringBack = () => {
    if (isBusy) return;
    void start(async () => {
      const answer = await (isBack ? chatService.bringFilesBack(chatId, target ? [target] : undefined, [redo]) : chatService.bringFilesBack(chatId, [file!.path]));
      setUndone(isBack ? undefined : answer);
      await copy.reload();
    });
  };
  return (
    <>
      <Waiting copy={copy} />
      {shown !== fileName(shown) && <p className={styles.path}>{shown}</p>}
      {file?.from && <Quiet>{t('files.before', { path: file.from })}</Quiet>}
      {file && <Notes of={file} />}
      {copy.value && !file && <Quiet>{t(asBefore ? 'files.asBefore' : 'files.unknown')}</Quiet>}
      {undone && backWords(undone.files, t).map(words => <Quiet key={words}>{words}</Quiet>)}
      <Buttons>
        {file?.isThere && (
          <QuietButton size="small" href={withWorkspaceUrl(chatService.fileUrl(chatId, file.path))} target="_blank" rel="noopener">{t('files.open')}</QuietButton>
        )}
        {(isBack || file?.canComeBack) && <QuietButton size="small" disabled={isBusy} changes onClick={bringBack}>{t(isBack ? 'ui.redo' : 'ui.undo')}</QuietButton>}
      </Buttons>
      {problem && <Trouble says={t('chat.details.notDone')} detail={problem} />}
      {steps.map(step => (
        <Section key={step.id} title={[step.node, formatDayAndTime(step.at)].filter(Boolean).join(' · ')}>
          <p className={styles.facts}>
            {step.isBack && <span>{t('files.takenBack')}</span>}
            {!step.isBack && step.kind !== 'changed' && <span>{t(`files.${step.kind}`)}</span>}
            <Counts of={step} />
          </p>
          <FileLines of={step} />
        </Section>
      ))}
    </>
  );
}
