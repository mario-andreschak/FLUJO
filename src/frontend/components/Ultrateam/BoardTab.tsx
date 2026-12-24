'use client';

import React, { useState } from 'react';
import {
  Box, Button, Chip, Collapse, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, Paper, Stack, TextField, Typography,
} from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { ULTRATEAM_GOAL_TASK, type UltrateamView, type UltrateamViewTask } from '@/shared/types/ultrateam';
import { LeadMessage, type Act } from './LeadMessage';

/**
 * The Board tab (#1870): the board's four columns; a task opens its details, rounds, checklist and the reviewer's note.
 * The person adds a task for a builder, and tells the lead about a task that should be different (#1918).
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

const TaskDetails: React.FC<{ task: UltrateamViewTask; children?: React.ReactNode }> = ({ task, children }) => {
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
      {children}
    </Box>
  );
};

const AddTaskDialog: React.FC<{ builders: string[]; onClose: () => void; act: Act; busy: boolean }> = ({ builders, onClose, act, busy }) => {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const [name, setName] = useState(builders[0] ?? '');
  const add = async () => {
    if (await act({ action: 'add-task', name, text: text.trim() })) onClose();
  };
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm" aria-labelledby="ultrateam-add-task">
      <DialogTitle id="ultrateam-add-task">{t('ultrateam.task.addTitle')}</DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>{t('ultrateam.task.addHint')}</Typography>
        <TextField autoFocus fullWidth margin="dense" multiline minRows={3} label={t('ultrateam.task.what')} value={text} onChange={(event) => setText(event.target.value)} />
        <TextField select fullWidth size="small" margin="dense" label={t('ultrateam.task.who')} value={name} onChange={(event) => setName(event.target.value)}>
          {builders.map((builder) => <MenuItem key={builder} value={builder}>{builder}</MenuItem>)}
        </TextField>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('ultrateam.member.cancel')}</Button>
        <Button variant="contained" disabled={busy || !text.trim() || !name} onClick={() => { void add(); }}>{t('ultrateam.member.addConfirm')}</Button>
      </DialogActions>
    </Dialog>
  );
};

export const BoardTab: React.FC<{ team: UltrateamView; act: Act; busy: boolean }> = ({ team, act, busy }) => {
  const { t } = useI18n();
  const [openTask, setOpenTask] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const live = team.status === 'working' || team.status === 'paused';
  const job = team.tasks.find((task) => task.taskId === ULTRATEAM_GOAL_TASK);
  const takesTasks = live && (job?.column === 'todo' || job?.column === 'doing');
  const builders = team.members.filter((member) => member.role === 'builder' && member.state !== 'retired').map((member) => member.name);
  return (
    <>
      {takesTasks && <Button variant="outlined" size="small" onClick={() => setAdding(true)} sx={{ mb: 1 }}>+ {t('ultrateam.task.add')}</Button>}
      {adding && <AddTaskDialog builders={builders} onClose={() => setAdding(false)} act={act} busy={busy} />}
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
                    <Collapse in={open} unmountOnExit><TaskDetails task={task}>{live && <LeadMessage act={act} busy={busy} taskId={task.taskId} />}</TaskDetails></Collapse>
                  </Paper>
                );
              })}
            </Box>
          );
        })}
      </Box>
    </>
  );
};
