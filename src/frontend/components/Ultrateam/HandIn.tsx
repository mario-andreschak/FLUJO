'use client';

import { useEffect, useState } from 'react';
import { Stack, Typography } from '@mui/material';
import Spinner from '@/frontend/components/shared/Spinner';
import { Fold } from '@/frontend/components/ui';
import { RichText } from '@/frontend/components/ui/RichText';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { UltrateamHandIn } from '@/shared/types/ultrateam';
import { readTask, type TeamPlace } from './api';
import { errorText } from './teamText';

const isMarkdown = (path: string) => /\.(md|markdown)$/i.test(path);

function Words({ children }: { children: string }) {
  return <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{children}</Typography>;
}

/** What a member handed in for a task, also when the team was stopped. It is read when the person opens the task. */
export function HandIn({ teamId, taskId, place }: { teamId: string; taskId: string; place: TeamPlace }) {
  const { t } = useI18n();
  const [read, setRead] = useState<{ handIn?: UltrateamHandIn; problem?: string }>();
  useEffect(() => {
    let isCurrent = true;
    readTask(teamId, taskId, place).then(
      (task) => { if (isCurrent) setRead({ handIn: task?.handIn }); },
      (error) => { if (isCurrent) setRead({ problem: errorText(error) }); },
    );
    return () => { isCurrent = false; };
  }, [teamId, taskId, place]);
  if (read && !read.handIn && !read.problem) return null;
  return (
    <div>
      <Typography component="h4" variant="body2" sx={{ fontWeight: 570 }}>{t('ultrateam.task.handIn')}</Typography>
      {!read && <Spinner />}
      {read?.problem && <Typography variant="body2" color="error">{read.problem}</Typography>}
      {read?.handIn && (
        <Stack spacing={0.5}>
          {read.handIn.summary && <RichText text={read.handIn.summary} />}
          {read.handIn.files.map(({ path, text }) => (text === undefined
            ? <Typography key={path} variant="body2" color="textSecondary">{t('ultrateam.task.handInOnlyName', { file: path })}</Typography>
            : <Fold key={path} title={path} defaultOpen={read.handIn!.files.length === 1}>{isMarkdown(path) ? <RichText text={text} /> : <Words>{text}</Words>}</Fold>))}
        </Stack>
      )}
    </div>
  );
}
