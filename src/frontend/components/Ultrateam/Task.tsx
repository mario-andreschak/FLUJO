'use client';

import type { ReactNode } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import { Fold, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Translator } from '@/frontend/i18n/core';
import { ULTRATEAM_GOAL_TASK, type UltrateamViewTask } from '@/shared/types/ultrateam';
import { TEST_STATES, checklistText } from './teamText';

const CHECK_MARKS: Record<NonNullable<UltrateamViewTask['checklistItems']>[number]['status'], string> = {
  pending: '○', in_progress: '◐', done: '●', cancelled: '–',
};

const taskName = (taskId: string, t: Translator) => (taskId === ULTRATEAM_GOAL_TASK ? t('ultrateam.task.whole') : taskId);

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <Typography component="h4" variant="body2" sx={{ fontWeight: 570 }}>{title}</Typography>
      {typeof children === 'string' ? <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{children}</Typography> : children}
    </div>
  );
}

interface TaskProps {
  task: UltrateamViewTask;
  /** Kept by the board, so that a task stays open when it moves to another column. */
  isOpen: boolean;
  onToggle: (isOpen: boolean) => void;
  menu: ReactNode;
  form: ReactNode;
  children?: ReactNode;
}

/** One task: who has it and how far it is, what a person can change about it; opened, everything the board knows about it. */
export default function Task({ task, isOpen, onToggle, menu, form, children }: TaskProps) {
  const { t } = useI18n();
  const { taskId, title, assignee, reviewer, round, checklistItems, tests, testCommands, problem, acceptance, reviewNote, reviewAccepted, parentTask, column } = task;
  const about = [
    taskName(taskId, t),
    assignee ? t('ultrateam.task.by', { name: assignee }) : t('ultrateam.task.nobody'),
    round && round > 1 && t('ultrateam.task.round', { count: round }),
    checklistText(checklistItems, t),
    column === 'review' && t('ultrateam.task.reviewer', { name: reviewer }),
  ].filter(Boolean).join(' · ');
  const testState = tests && TEST_STATES[tests];
  return (
    <Stack component="li" direction="row" data-task={taskId} sx={{ alignItems: 'flex-start' }}>
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Fold
          open={isOpen}
          onToggle={onToggle}
          title={(
            <Box component="span" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
              {title}
              <Typography component="span" variant="body2" color="textSecondary" sx={{ display: 'block' }}>{about}</Typography>
              {tests && (testState
                ? <StatusLabel state={testState} label={t(`ultrateam.tests.${tests}`)} />
                : <Typography component="span" variant="body2" color="textSecondary" sx={{ display: 'block' }}>{t(`ultrateam.tests.${tests}`)}</Typography>)}
            </Box>
          )}
        >
          <Stack spacing={1.5} sx={{ pl: 3 }}>
            {tests === 'declined' && <Typography variant="body2" color="textSecondary">{t('ultrateam.tests.declinedHint')}</Typography>}
            {parentTask && <Typography variant="body2" color="textSecondary">{t('ultrateam.task.part', { task: taskName(parentTask, t) })}</Typography>}
            {problem && <Part title={t('ultrateam.task.problem')}>{problem}</Part>}
            {acceptance && acceptance !== problem && <Part title={t('ultrateam.task.acceptance')}>{acceptance}</Part>}
            {testCommands && <Part title={t('ultrateam.task.tests')}>{testCommands.join('\n')}</Part>}
            {checklistItems && checklistItems.length > 0 && (
              <Part title={t('ultrateam.task.checklistTitle')}>
                <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
                  {checklistItems.map((item, index) => (
                    <Typography key={`${index}-${item.content}`} component="li" variant="body2" sx={{ textDecoration: item.status === 'cancelled' ? 'line-through' : undefined }}>
                      <span aria-hidden="true">{CHECK_MARKS[item.status]} </span>{item.content}{' '}
                      <Typography component="span" variant="body2" color="textSecondary">({t(`ultrateam.check.${item.status}`)})</Typography>
                    </Typography>
                  ))}
                </Box>
              </Part>
            )}
            {reviewNote && <Part title={`${t('ultrateam.task.reviewNote')} · ${t(reviewAccepted ? 'ultrateam.task.accepted' : 'ultrateam.task.changesAsked')}`}>{reviewNote}</Part>}
            {children}
          </Stack>
        </Fold>
        {form}
      </Box>
      {menu}
    </Stack>
  );
}
