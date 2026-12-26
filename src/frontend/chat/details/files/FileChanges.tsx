'use client';

import { useCallback, useState } from 'react';
import { backWords } from '@/frontend/components/ChangedFiles/backWords';
import { Counts } from '@/frontend/components/ChangedFiles/Counts';
import { FileLines } from '@/frontend/components/ChangedFiles/FileLines';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatService } from '@/frontend/services/chat';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { BroughtBackFiles, FileChange, FileStep } from '@/shared/types/earlierFiles';
import { Buttons, Quiet, Section, Trouble, Waiting } from '../pieces';
import type { ItemProps } from '../types';
import { useDoing } from '../useDoing';
import { fileName } from './changes';
import { useChangesOf, useServerCopy } from '../useServerCopy';
import styles from './Files.module.css';

interface FileOfChat {
  file?: FileChange;
  steps: FileStep[];
}

/** What of a file a person wants to know before they take changes back. */
function Notes({ of: { canComeBack, isChangedSince, isUnsure } }: { of: FileChange }) {
  const { t } = useI18n();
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
  const { t, formatDate } = useI18n();
  const read = useCallback(async (): Promise<FileOfChat> => {
    const file = (await chatService.getChangedFiles(chatId)).files.find(({ path, shown }) => path === id || shown === id);
    return { file, steps: file ? await chatService.getStepsOfFile(chatId, file.path) : [] };
  }, [chatId, id]);
  const copy = useServerCopy(read, useChangesOf(chatId, 'files'));
  const { isBusy, problem, start } = useDoing();
  const [undone, setUndone] = useState<BroughtBackFiles>();
  const { file, steps } = copy.value ?? { steps: [] };
  const shown = file?.shown ?? id;
  const isBack = undone?.files.some(({ outcome }) => outcome === 'back') === true;

  const bringBack = (paths: string[], calls?: number[]) => start(async () => {
    const answer = await chatService.bringFilesBack(chatId, paths, calls);
    setUndone(calls ? undefined : answer);
    await copy.reload();
  });
  return (
    <>
      <Waiting copy={copy} />
      {shown !== fileName(shown) && <p className={styles.path}>{shown}</p>}
      {file?.from && <Quiet>{t('files.before', { path: file.from })}</Quiet>}
      {file && <Notes of={file} />}
      {copy.value && !file && <Quiet>{t('files.asBefore')}</Quiet>}
      {undone && backWords(undone.files, t).map(words => <Quiet key={words}>{words}</Quiet>)}
      <Buttons>
        {file?.isThere && (
          <QuietButton size="small" href={withWorkspaceUrl(chatService.fileUrl(chatId, file.path))} target="_blank" rel="noopener">{t('files.open')}</QuietButton>
        )}
        {file?.canComeBack && (
          <QuietButton size="small" changes disabled={isBusy} onClick={() => void bringBack([file.path])}>{t('ui.undo')}</QuietButton>
        )}
        {isBack && (
          <QuietButton size="small" changes disabled={isBusy} onClick={() => void bringBack(undone.files.map(({ path }) => path), [undone.id])}>
            {t('files.keepAfterAll')}
          </QuietButton>
        )}
      </Buttons>
      {problem && <Trouble says={t('chat.details.notDone')} detail={problem} />}
      {steps.map(step => (
        <Section key={step.id} title={[step.node, formatDate(step.at, { dateStyle: 'short', timeStyle: 'short' })].filter(Boolean).join(' · ')}>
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
