import { useState } from 'react';
import Link from 'next/link';
import { Box, LinearProgress, Typography } from '@mui/material';
import { CutText, Fold, LongList, QuietButton, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useRefusalWords } from '@/frontend/hooks/useRefusalWords';
import type { TranslationKey } from '@/frontend/i18n';
import { chatAddress } from '@/frontend/utils/chatAddresses';
import { isAtWork, NAMES_OF_APPS, type BringInProblem, type BringingIn, type NotRead, type NotReadReason } from '@/shared/types/broughtChats';
import { bringInFile, endBringingIn, takeBack, type SendingChats } from './useBringingIn';

const REASONS: Readonly<Record<NotReadReason, TranslationKey>> = {
  format: 'bringIn.reason.format',
  gone: 'bringIn.reason.gone',
  'not-allowed': 'bringIn.reason.notAllowed',
  unreadable: 'bringIn.reason.unreadable',
};
const PROBLEMS: Readonly<Record<BringInProblem, TranslationKey>> = {
  'no-chats': 'bringIn.noChats',
  'backup-not-allowed': 'bringIn.backupNotAllowed',
};
/** So few chats are named at once, more in a fold. */
const FEW = 5;

const percent = (progress: number) => Math.round(Math.min(1, progress) * 100);

/** What came in or is on its way, in one line. */
export function useWordsOf(): (job: BringingIn) => string {
  const { t, tp, formatNumber } = useI18n();
  return ({ state, problem, progress, came, alreadyHere }) => {
    if (state === 'disk-full') return t('bringIn.diskFull');
    if (state === 'failed') return t(problem ? PROBLEMS[problem] : 'bringIn.failed');
    if (state !== 'finished') return t('bringIn.coming', { percent: formatNumber(percent(progress)) });
    const fresh = came.filter(({ isNew }) => isNew).length;
    return [
      ...(fresh || came.length === 0 ? [tp('bringIn.came', fresh)] : []),
      ...(came.length > fresh ? [tp('bringIn.gotMore', came.length - fresh)] : []),
      ...(alreadyHere ? [tp('bringIn.wereHere', alreadyHere)] : []),
    ].join(' · ');
  };
}

export function Sending({ sending }: { sending: SendingChats }) {
  const { t } = useI18n();
  const { file, sent, problem, stop } = sending;
  return (
    <Box>
      <Box role="status">
        <StatusLabel
          state={problem ? 'failed' : 'working'}
          label={t(problem === 'disk-full' ? 'settings.backup.sendingDiskFull' : problem ? 'settings.backup.sendingFailed' : 'settings.backup.sending', { name: file.name })}
        />
      </Box>
      {!problem && <LinearProgress aria-label={file.name} variant="determinate" value={percent(sent / file.size)} sx={{ my: 1 }} />}
      {problem && <QuietButton onClick={() => void bringInFile(file)} sx={{ ml: -1.5 }}>{t('common.tryAgain')}</QuietButton>}
      <QuietButton onClick={stop} sx={problem ? undefined : { ml: -1.5 }}>{t(problem ? 'settings.backup.remove' : 'settings.backup.stop')}</QuietButton>
    </Box>
  );
}

export function Coming({ job, onOpenChat }: { job: BringingIn; onOpenChat?: () => void }) {
  const { t, tp } = useI18n();
  const wordsOf = useWordsOf();
  const refusal = useRefusalWords();
  const [failure, setFailure] = useState<unknown>();
  const { state, title, came, notRead, damaged } = job;
  const atWork = isAtWork(job);
  const isDone = state === 'finished';
  const nameOf = ({ title: name, app, version }: NotRead) => name || (app ? [NAMES_OF_APPS[app], version].filter(Boolean).join(' ') : job.fileName ?? '');

  return (
    <Box sx={{ minWidth: 0 }}>
      <Box role="status">
        <StatusLabel state={atWork ? state === 'disk-full' ? 'needs-you' : 'working' : isDone ? 'done' : 'failed'} label={wordsOf(job)} />
      </Box>
      {atWork && (
        <>
          <LinearProgress aria-label={t('bringIn.title')} variant="determinate" value={percent(job.progress)} sx={{ my: 1 }} />
          {title && <CutText variant="body2" color="textSecondary" component="p">{title}</CutText>}
          <Typography variant="body2" color="textSecondary">{t('bringIn.goesOn')}</Typography>
        </>
      )}
      {isDone && came.length > 0 && (
        <Fold title={t('bringIn.whatCame')} defaultOpen={came.length <= FEW}>
          <LongList items={[...came].reverse()} itemKey={({ chat }) => chat}>
            {({ chat, title: name }) => (
              <Box sx={{ py: 0.5, overflowWrap: 'anywhere' }}><Link href={chatAddress(chat)} onClick={onOpenChat}>{name}</Link></Box>
            )}
          </LongList>
        </Fold>
      )}
      {!atWork && notRead.length > 0 && (
        <Fold title={tp('bringIn.notRead', notRead.length)} defaultOpen={notRead.length <= FEW}>
          <LongList items={notRead.map((one, index) => ({ ...one, index }))} itemKey={({ index }) => String(index)}>
            {one => (
              <Typography variant="body2" sx={{ py: 0.5, overflowWrap: 'anywhere' }}>{nameOf(one)}: {t(REASONS[one.reason])}</Typography>
            )}
          </LongList>
        </Fold>
      )}
      {isDone && damaged > 0 && <Typography variant="body2" color="textSecondary">{tp('bringIn.damaged', damaged)}</Typography>}
      {failure !== undefined && <Typography role="alert" color="error">{refusal(failure)}</Typography>}
      <Box sx={{ ml: -1.5 }}>
        {isDone && came.some(({ isNew }) => isNew) && (
          <QuietButton onClick={() => { takeBack(job).catch(setFailure); }}>{t('bringIn.takeBack')}</QuietButton>
        )}
        <QuietButton onClick={() => void endBringingIn(job)}>{t(atWork ? 'settings.backup.stop' : 'bringIn.fine')}</QuietButton>
      </Box>
    </Box>
  );
}
