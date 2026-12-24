'use client';

import React, { useState } from 'react';
import { Box, Button, Chip, Collapse, MenuItem, Paper, Stack, Typography } from '@mui/material';
import { Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Translator } from '@/frontend/i18n/core';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { ULTRATEAM_GOAL_TASK, type UltrateamViewTask } from '@/shared/types/ultrateam';
import { LeadMessage } from './LeadMessage';
import { useTaskChanges, type TaskChangesProps } from './TaskChanges';

/**
 * The Board tab (#1870): the board's four columns; a task opens its details, rounds, checklist and the reviewer's note.
 * The person adds a task for a builder, changes one, and tells the lead about one (#1918).
 */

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

const taskName = (taskId: string, t: Translator) => taskId === ULTRATEAM_GOAL_TASK ? t('ultrateam.task.whole') : taskId;

const TaskDetails: React.FC<{ task: UltrateamViewTask; children?: React.ReactNode }> = ({ task, children }) => {
  const { t } = useI18n();
  return (
    <Box sx={{ mt: 0.75 }} data-testid={`task-details-${task.taskId}`}>
      {task.parentTask && <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>{t('ultrateam.task.part', { task: taskName(task.parentTask, t) })}</Typography>}
      {task.problem && (
        <>
          <Typography variant="caption" sx={{ fontWeight: 700, display: 'block', mt: 0.5 }}>{t('ultrateam.task.problem')}</Typography>
          <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{task.problem}</Typography>
        </>
      )}
      {task.acceptance && task.acceptance !== task.problem && (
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
      {children}
    </Box>
  );
};

const AddTask: React.FC<{ builders: string[]; onClose: () => void; act: TaskChangesProps['act']; busy: boolean }> = ({ builders, onClose, act, busy }) => {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const [name, setName] = useState(builders[0] ?? '');
  const add = async () => {
    if (await act({ action: 'add-task', name, text: text.trim() })) onClose();
  };
  return (
    <Paper variant="outlined" component="section" aria-label={t('ultrateam.task.add')} sx={{ p: 1.5, mb: 1, borderRadius: 2 }}>
      <Stack spacing={1.5}>
        <Field autoFocus size="small" multiline minRows={2} label={t('ultrateam.task.what')} help={t('ultrateam.task.addHint')} value={text} onChange={(event) => setText(event.target.value)} />
        <Field select size="small" label={t('ultrateam.task.who')} value={name} onChange={(event) => setName(event.target.value)}>
          {builders.map((builder) => <MenuItem key={builder} value={builder}>{builder}</MenuItem>)}
        </Field>
        <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end' }}>
          <Button onClick={onClose}>{t('ultrateam.member.cancel')}</Button>
          <Button variant="contained" disabled={busy || !text.trim() || !name} onClick={() => { void add(); }}>{t('ultrateam.member.addConfirm')}</Button>
        </Stack>
      </Stack>
    </Paper>
  );
};

export const BoardTab: React.FC<TaskChangesProps> = ({ team, act, busy, machines }) => {
  const { t } = useI18n();
  const changes = useTaskChanges({ team, act, busy, machines });
  const [openTask, setOpenTask] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const live = team.status === 'working' || team.status === 'paused';
  const job = team.tasks.find((task) => task.taskId === ULTRATEAM_GOAL_TASK);
    const builders = team.members.filter((member) => member.role === 'builder' && member.state !== 'retired' && member.state !== 'stopped').map((member) => member.name);
  const takesTasks = live && builders.length > 0 && (job?.column === 'todo' || job?.column === 'doing');
  return (
    <>
      {takesTasks && (adding
        ? <AddTask builders={builders} onClose={() => setAdding(false)} act={act} busy={busy} />
        : <Button variant="outlined" size="small" onClick={() => setAdding(true)} sx={{ mb: 1 }}>+ {t('ultrateam.task.add')}</Button>)}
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
                  <Paper key={task.taskId} variant="outlined" sx={{ position: 'relative', p: 0.75, mt: 0.75, borderRadius: 1.5, overflowWrap: 'anywhere' }}>
                    <Box sx={{ position: 'absolute', top: 0, right: 0 }}>{changes.menu(task)}</Box>
                    <Box component="button" type="button" aria-expanded={open} aria-label={`${t('ultrateam.task.details')}: ${taskName(task.taskId, t)}`}
                      onClick={() => setOpenTask(open ? null : task.taskId)}
                      sx={{ all: 'unset', cursor: 'pointer', display: 'block', width: '100%', '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main' } }}>
                      <Typography variant="caption" sx={{ display: 'flex', alignItems: 'center', minHeight: 28, pr: 4.5, fontWeight: 700 }}>{taskName(task.taskId, t)}</Typography>
                      <Typography variant="body2" sx={{ display: 'block' }}>{task.title}</Typography>
                      <Stack direction="row" spacing={0.5} useFlexGap sx={{ flexWrap: 'wrap', mt: 0.5 }}>
                        <Chip size="small" variant="outlined" label={task.assignee ? t('ultrateam.task.by', { name: task.assignee }) : t('ultrateam.task.nobody')} />
                        {task.round && task.round > 1 ? <Chip size="small" variant="outlined" label={t('ultrateam.task.round', { count: task.round })} /> : null}
                        {task.checklist ? <Chip size="small" variant="outlined" label={task.checklist} /> : null}
                        {task.column === 'review' && <Chip size="small" variant="outlined" label={t('ultrateam.task.reviewer', { name: task.reviewer })} />}
                        {task.tests && <Chip size="small" variant="outlined" color={TESTS[task.tests].color} label={t(TESTS[task.tests].label)} />}
                      </Stack>
                      {task.tests === 'declined' && <Typography variant="caption" color="text.secondary">{t('ultrateam.tests.declinedHint')}</Typography>}
                    </Box>
                    {changes.form(task)}
                    <Collapse in={open} unmountOnExit><TaskDetails task={task}>{changes.about(task)}{live && <LeadMessage act={act} busy={busy} taskId={task.taskId} />}</TaskDetails></Collapse>
                  </Paper>
                );
              })}
            </Box>
          );
        })}
      </Box>
      {changes.rest}
    </>
  );
};
