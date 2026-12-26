'use client';

import { Suspense, useEffect, useState } from 'react';
import { Stack, Typography } from '@mui/material';
import Spinner from '@/frontend/components/shared/Spinner';
import { Fold, Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { lazyOptional } from '@/frontend/lazy';
import { reasonOf } from '@/frontend/utils/request';
import type { UltrateamHandIn } from '@/shared/types/ultrateam';
import { readTask, type TeamPlace } from './api';

const RichText = lazyOptional(() => import('@/frontend/components/ui/RichText').then((texts) => texts.RichText), { name: 'HandInText' });
const isMarkdown = (path: string) => /\.(md|markdown)$/i.test(path);

function Words({ children }: { children: string }) {
  return <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{children}</Typography>;
}

function Formatted({ children }: { children: string }) {
  return <Suspense fallback={<Words>{children}</Words>}><RichText text={children} /></Suspense>;
}

/** What a member handed in for a task, also when the team was stopped. It is read when the person opens the task. */
export function HandIn({ teamId, taskId, place }: { teamId: string; taskId: string; place: TeamPlace }) {
  const { t } = useI18n();
  const [read, setRead] = useState<{ handIn?: UltrateamHandIn; problem?: string }>();
  useEffect(() => {
    let isCurrent = true;
    readTask(teamId, taskId, place).then(
      (task) => { if (isCurrent) setRead({ handIn: task?.handIn }); },
      (error) => { if (isCurrent) setRead({ problem: reasonOf(error) }); },
    );
    return () => { isCurrent = false; };
  }, [teamId, taskId, place]);
  if (read && !read.handIn && !read.problem) return null;
  return (
    <div>
      <Typography component="h4" variant="body2" sx={{ fontWeight: 570 }}>{t('ultrateam.task.handIn')}</Typography>
      {!read && <Spinner />}
      {read?.problem && <Typography component="div" variant="body2" color="error"><Reason>{read.problem}</Reason></Typography>}
      {read?.handIn && (
        <Stack spacing={0.5}>
          {read.handIn.summary && <Formatted>{read.handIn.summary}</Formatted>}
          {read.handIn.files.map(({ path, text }) => (text === undefined
            ? <Typography key={path} variant="body2" color="textSecondary">{t('ultrateam.task.handInOnlyName', { file: path })}</Typography>
            : <Fold key={path} title={path} defaultOpen={read.handIn!.files.length === 1}>{isMarkdown(path) ? <Formatted>{text}</Formatted> : <Words>{text}</Words>}</Fold>))}
        </Stack>
      )}
    </div>
  );
}
