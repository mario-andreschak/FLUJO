"use client";

import React, { useState } from 'react';
import { Box, LinearProgress, Stack, Typography } from '@mui/material';
import { Fold, LongList, Question, QuietButton, StatusLabel, type StatusState } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { withWorkspaceUrl, workspacePageUrl } from '@/frontend/utils/workspaceSelection';
import { isAtWork, type BackupJob, type LeftOut, type LeftOutReason, type StillNeeded } from '@/shared/types/backup';
import { RESTORE_PARTS } from './BackupParts';
import { saveBackup, type SendingFile } from './useBackups';
import { useSize } from './useSize';

const REASONS: Readonly<Record<LeftOutReason, TranslationKey>> = {
  'agent-memory': 'settings.backup.leftOut.agentMemory',
  unreadable: 'settings.backup.leftOut.unreadable',
  incomplete: 'settings.backup.leftOut.incomplete',
  missing: 'settings.backup.leftOut.missing',
  'host-access': 'settings.backup.leftOut.hostAccess',
  'start-value': 'settings.backup.leftOut.startValue',
  link: 'settings.backup.leftOut.link',
  name: 'settings.backup.leftOut.name',
};
const ERRORS: Readonly<Record<NonNullable<BackupJob['error']>, TranslationKey>> = {
  newer: 'settings.backup.newer',
  invalid: 'settings.backup.invalid',
  failed: 'settings.backup.restoreIncomplete',
};
const RESTORED: Readonly<Record<'complete' | 'partial' | 'failed' | 'empty', [StatusState, TranslationKey]>> = {
  complete: ['done', 'settings.backup.restored'],
  partial: ['needs-you', 'settings.backup.restorePartial'],
  failed: ['failed', 'settings.backup.restoreIncomplete'],
  empty: ['failed', 'settings.backup.restoreEmpty'],
};

const WHERE_NEEDED: Readonly<Record<StillNeeded['selection'], [string, TranslationKey]>> = {
  models: ['/models', 'settings.backup.openModels'],
  mcpServers: ['/mcp', 'settings.backup.openApps'],
  globalEnvVars: ['/settings?section=globalEnv', 'settings.backup.openValues'],
};

const leftOutKey = ({ selection, name, chat, reason }: LeftOut) => JSON.stringify([selection, name, chat, reason]);

interface RowProps {
  title: string;
  state: StatusState;
  text: string;
  detail?: string;
  progress?: { done: number; total: number };
  actions: React.ReactNode;
  children?: React.ReactNode;
}

function Row({ title, state, text, detail, progress, actions, children }: RowProps) {
  const percent = progress?.total ? Math.min(100, progress.done / progress.total * 100) : undefined;
  return (
    <Box sx={{ py: 1.5, minWidth: 0 }}>
      <Typography sx={{ overflowWrap: 'anywhere' }}>{title}</Typography>
      <Box role="status"><StatusLabel state={state} label={text} /></Box>
      {detail && <Typography variant="body2" color="textSecondary" sx={{ overflowWrap: 'anywhere' }}>{detail}</Typography>}
      {progress && (
        <LinearProgress aria-label={title} aria-valuetext={detail} variant={percent === undefined ? 'indeterminate' : 'determinate'} value={percent} sx={{ my: 1 }} />
      )}
      {children}
      <Stack direction="row" sx={{ flexWrap: 'wrap', ml: -1.5 }}>{actions}</Stack>
    </Box>
  );
}

interface BackupJobsProps {
  /** Folds what is over under this title. What is at work or waits for the person is seen. */
  list?: { title: string; help?: string };
  backups: readonly BackupJob[];
  file?: SendingFile | null;
  /** For what a person has to look at before it comes back. */
  onReview?: (backup: BackupJob) => void;
  onRestore?: (backup: BackupJob) => void;
  onSendAgain?: () => void;
  onAsk: (method: 'POST' | 'DELETE', backup: BackupJob, body?: { undo: true }) => void;
}

/** What is being saved or restored, how far it is, and the backups that are kept here. */
export default function BackupJobs({ list, backups, file, onReview, onRestore, onSendAgain, onAsk }: BackupJobsProps) {
  const { t, tp, formatDate, formatList, formatNumber } = useI18n();
  const size = useSize();
  const [toRemove, setToRemove] = useState<BackupJob | null>(null);
  const [asking, setAsking] = useState(false);
  const [toUndo, setToUndo] = useState<BackupJob | null>(null);
  const isAnythingOpen = backups.some((backup) => isAtWork(backup) || backup.state === 'review');

  const titleOf = ({ kind, createdAt, fileName }: BackupJob) => kind === 'backup'
    ? t('settings.backup.of', { date: formatDate(createdAt, { dateStyle: 'medium', timeStyle: 'short' }) })
    : t('settings.backup.restoreOf', { name: fileName });

  const resultOf = ({ kind, state, error, selections, missingBytes, backup, restore, agents, isUndoing, undone }: BackupJob): [StatusState, string] => {
    if (state === 'waiting') return ['paused', t('settings.backup.waiting')];
    if (state === 'review') return ['needs-you', t('settings.personaRecovery.review')];
    if (state === 'disk-full') return ['needs-you', missingBytes ? t('settings.backup.diskFull', { size: size(missingBytes) }) : t('settings.storageUsage.short')];
    if (state === 'running' && isUndoing) return ['working', t('settings.backup.undoing')];
    if (state === 'finished' && undone) return ['done', undone.kept > 0 ? tp('settings.backup.undone.except', undone.kept) : t('settings.backup.undone')];
    if (state === 'running') return ['working', t(kind === 'backup' ? 'settings.backup.creating' : 'settings.backup.restoring')];
    if (state === 'failed') return ['failed', t(kind === 'restore' ? ERRORS[error ?? 'failed'] : selections.length > 0 ? 'settings.backup.createFailed' : 'settings.backup.unusable')];
    if (kind === 'backup') return backup?.status === 'partial' ? ['needs-you', t('settings.backup.partial')] : ['done', t('settings.backup.created')];
    if (agents) return ['done', t('settings.personaRecovery.success', { workspace: agents.preview?.destinationWorkspace ?? agents.destination })];
    if (restore?.code === 'HOST_ACCESS_REQUIRED') return ['needs-you', t('settings.backup.restoreHostAccess')];
    if (restore?.status === 'complete' && restore.stillNeeded) return ['needs-you', t('settings.backup.restoredNeeds')];
    const [restoreState, text] = RESTORED[restore?.status ?? 'failed'];
    return [restoreState, t(text)];
  };

  const reasonOf = ({ selection, reason }: LeftOut): TranslationKey =>
    reason === 'agent-memory' && selection === 'automations' ? 'settings.backup.leftOut.agentAutomations' : REASONS[reason];

  const nameOf = ({ selection, name, chat, count }: LeftOut) => {
    if (count !== undefined) return formatNumber(count);
    const part = RESTORE_PARTS.find(({ key }) => key === selection);
    const known = name || (part ? t(part.label) : selection);
    return chat ? t('settings.backup.leftOut.ofChat', { name: known, chat }) : known;
  };

  const row = (backup: BackupJob) => {
    const { kind, state, bytesDone, bytesTotal, error, path, agents, selections, undone, undoUntil } = backup;
    const { leftOut, restore } = undone ? { leftOut: [], restore: undefined } : backup;
    const [resultState, text] = resultOf(backup);
    const atWork = isAtWork(backup);
    const isKept = kind === 'backup' && state === 'finished';
    const mayTryAgain = state === 'failed' ? error !== 'invalid' && selections.length > 0 : state === 'finished' && restore?.retryHelps;
    const needed = state === 'finished' && restore?.stillNeeded || [];
    const keptAgents = state === 'finished' && agents?.preview?.keptPersonas;
    const detail = atWork
      ? bytesTotal ? t('settings.backup.progress', { done: size(bytesDone), total: size(bytesTotal) }) : undefined
      : isKept ? [size(backup.size ?? 0), path && t('settings.backup.path', { path })].filter(Boolean).join(' · ')
        : keptAgents && keptAgents.length > 0 ? t('settings.personaRecovery.kept', { names: formatList(keptAgents) }) : undefined;
    return (
      <Row
        title={titleOf(backup)}
        state={resultState}
        text={text}
        detail={detail}
        progress={state === 'running' ? { done: bytesDone, total: bytesTotal } : undefined}
        actions={(
          <>
            {isKept && <QuietButton onClick={() => saveBackup(backup)}>{t('settings.backup.save')}</QuietButton>}
            {isKept && <QuietButton onClick={() => onRestore?.(backup)}>{t('settings.backup.restoreAction')}</QuietButton>}
            {state === 'review' && <QuietButton onClick={() => onReview?.(backup)}>{t('settings.personaRecovery.inspect')}</QuietButton>}
            {agents && state === 'finished' && <QuietButton href={workspacePageUrl(agents.destination)}>{t('settings.personaRecovery.open')}</QuietButton>}
            {state === 'finished' && !!restore?.selectionResults?.automations?.restored && (
              <QuietButton href={withWorkspaceUrl('/automation/triggers')}>{t('settings.backup.openAutomations')}</QuietButton>
            )}
            {[...new Set(needed.map(({ selection }) => selection))].map(selection => {
              const [page, label] = WHERE_NEEDED[selection];
              return <QuietButton key={selection} href={withWorkspaceUrl(page)}>{t(label)}</QuietButton>;
            })}
            {undoUntil !== undefined && !atWork && <QuietButton onClick={() => setToUndo(backup)}>{t('ui.undo')}</QuietButton>}
            {mayTryAgain && <QuietButton onClick={() => onAsk('POST', backup)}>{t('common.tryAgain')}</QuietButton>}
            <QuietButton onClick={() => { if (isKept || undoUntil !== undefined && !atWork) { setToRemove(backup); setAsking(true); } else onAsk('DELETE', backup); }}>
              {t(atWork ? 'settings.backup.stop' : 'settings.backup.remove')}
            </QuietButton>
          </>
        )}
      >
        {Object.entries(Object.groupBy(needed, ({ selection, what }) => `settings.backup.needs.${selection}.${what}`)).map(([text, items = []]) => (
          <Typography key={text} sx={{ my: 1, overflowWrap: 'anywhere' }}>{t(text as TranslationKey, { names: formatList(items.map(({ name }) => name)) })}</Typography>
        ))}
        {state === 'finished' && !!restore?.automations?.switchedOff && (
          <Typography sx={{ my: 1 }}>{tp('settings.backup.switchedOff', restore.automations.switchedOff)}</Typography>
        )}
        {state === 'finished' && !!restore?.automations?.newAddress && (
          <Typography sx={{ my: 1 }}>{tp('settings.backup.newAddress', restore.automations.newAddress)}</Typography>
        )}
        {leftOut.length > 0 && !atWork && (
          <Fold title={t(kind === 'backup' ? 'settings.backup.leftOut.backup' : 'settings.backup.leftOut.restore')}>
            <LongList items={leftOut} itemKey={leftOutKey}>
              {entry => (
                <Typography variant="body2" sx={{ py: 0.5, overflowWrap: 'anywhere' }}>
                  {t(reasonOf(entry), { name: nameOf(entry) })}
                </Typography>
              )}
            </LongList>
          </Fold>
        )}
      </Row>
    );
  };

  const rows = <LongList items={backups} itemKey={({ id }) => id} label={list?.title ?? t('settings.backup.list')}>{row}</LongList>;
  return (
    <>
      {file && (
        <Row
          title={t('settings.backup.sending', { name: file.file.name })}
          state={file.problem ? 'failed' : 'working'}
          text={t(file.problem === 'disk-full' ? 'settings.backup.sendingDiskFull' : file.problem ? 'settings.backup.sendingFailed' : 'settings.backup.sendingHelp')}
          detail={t('settings.backup.progress', { done: size(file.sent), total: size(file.file.size) })}
          progress={file.problem ? undefined : { done: file.sent, total: file.file.size }}
          actions={(
            <>
              {file.problem && <QuietButton onClick={onSendAgain}>{t('common.tryAgain')}</QuietButton>}
              <QuietButton onClick={file.stop}>{t(file.problem ? 'settings.backup.remove' : 'settings.backup.stop')}</QuietButton>
            </>
          )}
        />
      )}
      {list ? (
        <Fold title={list.title} defaultOpen={isAnythingOpen}>
          {list.help && <Typography variant="body2" color="textSecondary">{list.help}</Typography>}
          {backups.length > 0 ? rows : <Typography color="textSecondary">{t('settings.backup.list.none')}</Typography>}
        </Fold>
      ) : rows}
      <Question
        open={asking}
        title={t('common.deleteConfirm.title', { name: toRemove ? titleOf(toRemove) : '' })}
        description={t(toRemove?.undoUntil === undefined ? 'common.deleteConfirm.body' : 'settings.backup.removeUndo')}
        actionLabel={t('settings.backup.remove')}
        safeLabel={t('common.cancel')}
        onAction={() => { setAsking(false); if (toRemove) onAsk('DELETE', toRemove); }}
        onClose={() => setAsking(false)}
      />
      <Question
        open={toUndo !== null}
        title={t('settings.backup.undoTitle')}
        description={t('settings.backup.undoBody')}
        actionLabel={t('ui.undo')}
        safeLabel={t('common.cancel')}
        onAction={() => { setToUndo(null); if (toUndo) onAsk('POST', toUndo, { undo: true }); }}
        onClose={() => setToUndo(null)}
      />
    </>
  );
}
