'use client';

import { Alert, Box } from '@mui/material';
// eslint-disable-next-line flujo/dialog-through-shell -- covers the whole page, so it is neither a question nor a side panel
import Dialog from '@mui/material/Dialog';
import { useState } from 'react';
import { accessWatch } from '@/frontend/access/accessWatch';
import { peopleListGoneIn, type PeopleListGone as Gone } from '@/frontend/access/peopleListGoneIn';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { lazyOptional } from '@/frontend/lazy';
import type { StorageStatus } from '@/shared/types/waitingSave';
import DockerNotice from './DockerNotice';

const PeopleListGone = lazyOptional(() => import('@/frontend/access/PeopleListGone').then(({ PeopleListGone: Page }) => Page), { name: 'PeopleListGone' });
const SignInBeforeNotice = lazyOptional(() => import('@/frontend/access/SignInBeforeNotice'), { name: 'SignInBeforeNotice' });

async function readStatus(): Promise<{ status?: StorageStatus; gone?: Gone } | null> {
  try {
    const response = await fetch('/api/storage-status', { cache: 'no-store' });
    return response.ok ? { status: await response.json() as StorageStatus } : { gone: await peopleListGoneIn(response) };
  } catch {
    return null;
  }
}

/** Says on every page what FLUJO could not save yet, why, and that it keeps trying. Also that new work waits for memory, what is missing in Docker, and that the list of people is not there. */
export default function StorageNotice() {
  const { t } = useI18n();
  const [status, setStatus] = useState<StorageStatus | null>(null);
  const [gone, setGone] = useState<Gone>();
  const read = async () => {
    const next = await readStatus();
    if (next?.gone) setGone(next.gone);
    if (!next?.status) return false;
    setStatus(next.status);
  };
  useUpToDate(['saving'], read);
  const goOn = () => void accessWatch.check().finally(() => setGone(undefined));
  const waiting = status?.waiting ?? [];

  const problems = [...new Set(waiting.map(save => save.problem))];
  return (
    <Box role="status">
      {problems.map(problem => (
        <Alert key={problem} severity="warning" sx={{ borderRadius: 0 }}>
          {t(`storage.notSaved.${problem}`)}{' '}
          {t('storage.waiting', {
            things: [...new Set(waiting.filter(save => save.problem === problem).map(save => t(`storage.kind.${save.kind}`)))].join(', '),
          })}{' '}
          {t('storage.keepOpen')}
        </Alert>
      ))}
      {status?.workWaitsForMemory && <Alert severity="warning" sx={{ borderRadius: 0 }}>{t('storage.workWaitsForMemory')}</Alert>}
      {status?.traceNotWritten && <Alert severity="warning" sx={{ borderRadius: 0 }}>{t('storage.traceNotWritten')}</Alert>}
      {status && <DockerNotice lostWithContainer={status.lostWithContainer} isComputerUnknown={status.isComputerUnknown} />}
      {status?.didPeopleSignInBefore && <SignInBeforeNotice onAnswered={() => void read()} />}
      {gone && (
        <Dialog open fullScreen aria-labelledby="people-list-gone" sx={{ zIndex: 'tooltip' }}>
          <PeopleListGone gone={gone} onBack={goOn} />
        </Dialog>
      )}
    </Box>
  );
}
