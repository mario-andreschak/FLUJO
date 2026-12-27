'use client';

import { useState } from 'react';
import { MenuItem, Stack, Typography } from '@mui/material';
import { Field, MainButton, QuietButton, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useKeptHere } from '@/frontend/hooks/useKeptHere';
import { useFocusNext } from '@/frontend/hooks/useFocusNext';
import { closeOnEscape } from '@/frontend/utils/closeOnEscape';
import { ULTRATEAM_GOAL_TASK } from '@/shared/types/ultrateam';
import BoardColumns from './BoardColumns';
import Task from './Task';
import { useTaskChanges, type TaskChangesProps } from './TaskChanges';
import { isTeamLive } from './teamText';
import type { Act } from './useTeam';

function AddTask({ teamId, builders, onClose, act, busy }: { teamId: string; builders: string[]; onClose: () => void; act: Act; busy: boolean }) {
  const { t } = useI18n();
  const [written, keep] = useKeptHere<{ text: string; name: string; operationId?: string }>(`team/${teamId}/new-task`);
  const { text, name: chosen, operationId } = written ?? { text: '', name: '' };
  const name = builders.includes(chosen) ? chosen : builders[0] ?? '';
  const add = async () => {
    const id = operationId ?? crypto.randomUUID();
    keep({ text, name, operationId: id });
    if (!await act({ action: 'add-task', name, text: text.trim(), operationId: id })) return;
    keep(undefined);
    onClose();
  };
  return (
    <Stack component="form" aria-label={t('ultrateam.task.add')} spacing={1.5} sx={{ my: 1.5 }} onKeyDown={closeOnEscape(onClose)} onSubmit={(event) => { event.preventDefault(); void add(); }}>
      <Field autoFocus size="small" multiline minRows={2} label={t('ultrateam.task.what')} help={t('ultrateam.task.addHint')} value={text} onChange={(event) => keep({ text: event.target.value, name, operationId })} />
      <Field select size="small" label={t('ultrateam.task.who')} value={name} onChange={(event) => keep({ text, name: event.target.value, operationId })}>
        {builders.map((builder) => <MenuItem key={builder} value={builder}>{builder}</MenuItem>)}
      </Field>
      <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end' }}>
        <QuietButton onClick={onClose}>{t('ultrateam.member.cancel')}</QuietButton>
        <MainButton type="submit" disabled={busy || !text.trim() || !name}>{t('ultrateam.member.addConfirm')}</MainButton>
      </Stack>
    </Stack>
  );
}

/** The team's tasks by how far they are. A person adds one for a builder, changes one, or tells the lead what should be different (#1918). */
export default function Board({ team, act, busy, machines }: TaskChangesProps) {
  const { t } = useI18n();
  const changes = useTaskChanges({ team, act, busy, machines });
  const [isAdding, setIsAdding] = useState(false);
  const [addButton, focusAddButton] = useFocusNext();
  const [openTasks, setOpenTasks] = useState<Partial<Record<string, boolean>>>({});
  const isLive = isTeamLive(team);
  const wholeJob = team.tasks.find(({ taskId }) => taskId === ULTRATEAM_GOAL_TASK);
  const builders = team.members.filter(({ role, state }) => role === 'builder' && state !== 'retired' && state !== 'stopped').map(({ name }) => name);
  const takesTasks = isLive && builders.length > 0 && (wholeJob?.column === 'todo' || wholeJob?.column === 'doing');
  return (
    <Section title={t('ultrateam.tab.board')} action={takesTasks && !isAdding && <QuietButton ref={addButton} onClick={() => setIsAdding(true)}>{t('ultrateam.task.add')}</QuietButton>}>
      {takesTasks && isAdding && <AddTask teamId={team.teamId} builders={builders} onClose={() => { setIsAdding(false); focusAddButton(); }} act={act} busy={busy} />}
      {team.tasks.length === 0 && <Typography variant="body2" color="textSecondary">{t('ultrateam.column.empty')}</Typography>}
      <BoardColumns items={(column) => team.tasks.filter((task) => task.column === column)}>
        {(task) => (
          <Task
            key={task.taskId}
            task={task}
            isOpen={openTasks[task.taskId] ?? false}
            onToggle={(isOpen) => setOpenTasks((now) => ({ ...now, [task.taskId]: isOpen }))}
            menu={changes.menu(task)}
            form={changes.form(task)}
          >
            {changes.about(task)}
          </Task>
        )}
      </BoardColumns>
      {changes.rest}
    </Section>
  );
}
