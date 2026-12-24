'use client';

import React, { useState } from 'react';
import { Box, Chip, Collapse, Paper, Stack, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { UltrateamView, UltrateamViewTask } from '@/shared/types/ultrateam';

/** The Board tab (#1870): the board's four columns; a task opens its details, rounds, checklist and the reviewer's note. */

const COLUMNS: Array<{ id: UltrateamViewTask['column']; label: TranslationKey }> = [
  { id: 'todo', label: 'ultrateam.column.todo' },
  { id: 'doing', label: 'ultrateam.column.doing' },
  { id: 'review', label: 'ultrateam.column.review' },
  { id: 'done', label: 'ultrateam.column.done' },
];

const TESTS: Record<NonNullable<UltrateamViewTask['tests']>, { label: TranslationKey; color: 'default' | 'info' | 'success' | 'warning' | 'error' }> = {
  waiting: { label: 'ultrateam.tests.waiting', color: 'default' },
  asking: { label: 'ultrateam.tests.asking', color: 'warning' },
  declined: { label: 'ultrateam.tests.declined', color: 'warning' },
  running: { label: 'ultrateam.tests.running', color: 'info' },
  passed: { label: 'ultrateam.tests.passed', color: 'success' },
  failed: { label: 'ultrateam.tests.failed', color: 'error' },
};

const CHECK_MARK: Record<NonNullable<UltrateamViewTask['checklistItems']>[number]['status'], string> = {
  pending: '○', in_progress: '◐', done: '●', cancelled: '–',
};

const TaskDetails: React.FC<{ task: UltrateamViewTask }> = ({ task }) => {
  const { t } = useI18n();
  return (
    <Box sx={{ mt: 0.75 }} data-testid={`task-details-${task.taskId}`}>
      {task.parentTask && <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>{t('ultrateam.task.part', { task: task.parentTask })}</Typography>}
      {task.problem && (
        <>
          <Typography variant="caption" sx={{ fontWeight: 700, display: 'block', mt: 0.5 }}>{t('ultrateam.task.problem')}</Typography>
          <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{task.problem}</Typography>
        </>
      )}
      {task.acceptance && (
        <>
          <Typography variant="caption" sx={{ fontWeight: 700, display: 'block', mt: 0.5 }}>{t('ultrateam.task.acceptance')}</Typography>
          <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{task.acceptance}</Typography>
        </>
      )}
      {task.checklistItems?.length ? (
        <>
          <Typography variant="caption" sx={{ fontWeight: 700, display: 'block', mt: 0.5 }}>{t('ultrateam.task.checklistTitle')}{task.checklist ? ` · ${task.checklist}` : ''}</Typography>
          <Stack component="ul" spacing={0.25} sx={{ listStyle: 'none', p: 0, m: 0 }}>
            {task.checklistItems.map((item, index) => (
              <Typography key={`${index}-${item.content}`} component="li" variant="body2" sx={{ textDecoration: item.status === 'cancelled' ? 'line-through' : 'none' }}>
                <span aria-hidden>{CHECK_MARK[item.status]} </span>{item.content} <Typography component="span" variant="caption" color="text.secondary">({t(`ultrateam.check.${item.status}` as TranslationKey)})</Typography>
              </Typography>
            ))}
          </Stack>
        </>
      ) : null}
      {task.reviewNote && (
        <>
          <Typography variant="caption" sx={{ fontWeight: 700, display: 'block', mt: 0.5 }}>
            {t('ultrateam.task.reviewNote')} · {task.reviewAccepted ? t('ultrateam.task.accepted') : t('ultrateam.task.changesAsked')}
          </Typography>
          <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{task.reviewNote}</Typography>
        </>
      )}
    </Box>
  );
};

export const BoardTab: React.FC<{ team: UltrateamView }> = ({ team }) => {
  const { t } = useI18n();
  const [openTask, setOpenTask] = useState<string | null>(null);
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr', md: 'repeat(4, 1fr)' }, gap: 1 }}>
      {COLUMNS.map((column) => {
        const tasks = team.tasks.filter((task) => task.column === column.id);
        return (
          <Box key={column.id} role="group" aria-label={t(column.label)} sx={{ bgcolor: 'action.hover', borderRadius: 2, p: 1, minHeight: 80 }}>
            <Typography variant="caption" sx={{ fontWeight: 700 }}>{t(column.label)} · {tasks.length}</Typography>
            {tasks.length === 0 && <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>{t('ultrateam.column.empty')}</Typography>}
            {tasks.map((task) => {
              const open = openTask === task.taskId;
              return (
                <Paper key={task.taskId} variant="outlined" sx={{ p: 0.75, mt: 0.75, borderRadius: 1.5 }}>
                  <Box component="button" type="button" aria-expanded={open} aria-label={`${t('ultrateam.task.details')}: ${task.taskId}`}
                    onClick={() => setOpenTask(open ? null : task.taskId)}
                    sx={{ all: 'unset', cursor: 'pointer', display: 'block', width: '100%', '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main' } }}>
                    <Typography variant="caption" sx={{ display: 'block', fontWeight: 700 }}>{task.taskId}</Typography>
                    <Typography variant="body2" sx={{ display: 'block' }}>{task.title}</Typography>
                    <Stack direction="row" spacing={0.5} useFlexGap sx={{ flexWrap: 'wrap', mt: 0.5 }}>
                      <Chip size="small" variant="outlined" label={t('ultrateam.task.by', { name: task.assignee })} />
                      {task.round && task.round > 1 ? <Chip size="small" variant="outlined" label={t('ultrateam.task.round', { count: task.round })} /> : null}
                      {task.checklist ? <Chip size="small" variant="outlined" label={task.checklist} /> : null}
                      {task.column === 'review' && <Chip size="small" variant="outlined" label={t('ultrateam.task.reviewer', { name: task.reviewer })} />}
                      {task.tests && <Chip size="small" variant="outlined" color={TESTS[task.tests].color} label={t(TESTS[task.tests].label)} />}
                    </Stack>
                    {task.tests === 'declined' && <Typography variant="caption" color="text.secondary">{t('ultrateam.tests.declinedHint')}</Typography>}
                  </Box>
                  <Collapse in={open} unmountOnExit><TaskDetails task={task} /></Collapse>
                </Paper>
              );
            })}
          </Box>
        );
      })}
    </Box>
  );
};
