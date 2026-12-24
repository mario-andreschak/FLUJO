'use client';

import { useState, type ReactNode } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import { Field, Fold, ItemRow, MainButton, MoreMenu, QuietButton, UndoToast, type MoreMenuItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Translator } from '@/frontend/i18n/core';
import {
  ULTRATEAM_GOAL_TASK, type UltrateamAction, type UltrateamTaskChange, type UltrateamView, type UltrateamViewMember, type UltrateamViewTask,
} from '@/shared/types/ultrateam';
import type { Act } from './LeadMessage';
import { TEAM_MACHINE, useModelChoices, type TeamMachines } from './MembersTab';

type NewState = Omit<Extract<UltrateamAction, { action: 'change-task' }>, 'action' | 'taskId'>;
/** What was just changed. Undo of a text for a finished task takes back the task that was made from it. */
interface JustChanged { id: string; message: string; taskId: string; back: NewState | 'the new task' }

export interface TaskChangesProps { team: UltrateamView; act: Act; busy: boolean; machines: TeamMachines }

const OUTSIDE_PROGRAMS: Record<NonNullable<UltrateamViewMember['outside']>, string> = { claude: 'Claude Code', codex: 'Codex' };
const canTakeWork = ({ role, state }: UltrateamViewMember) => role !== 'reviewer' && state !== 'retired' && state !== 'stopped';

function whatOf(change: UltrateamTaskChange, t: Translator): string {
  return change.what.map((what) => {
    if (what !== 'assignee') return what === 'given_out' ? '' : t(`ultrateam.task.changed.${what}`);
    return change.assignee ? t('ultrateam.task.changed.assignee', { name: change.assignee }) : t('ultrateam.task.changed.nobody');
  }).filter(Boolean).join(', ');
}

function Texts({ problem, acceptance }: { problem: string; acceptance: string }) {
  const { t } = useI18n();
  return (
    <>
      <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{problem}</Typography>
      {acceptance !== problem && <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{t('ultrateam.task.acceptance')}: {acceptance}</Typography>}
    </>
  );
}

function History({ changes }: { changes: UltrateamTaskChange[] }) {
  const { t, formatDate, formatNumber } = useI18n();
  return (
    <Fold title={t('ultrateam.task.changes', { count: formatNumber(changes.length) })}>
      <Stack component="ul" spacing={1} sx={{ listStyle: 'none', m: 0, p: 0, overflowWrap: 'anywhere' }}>
        {changes.map((change, index) => (
          <li key={changes.length - index}>
            <Typography variant="body2" color="textSecondary">
              {[
                whatOf(change, t), change.by && t('ultrateam.task.changedBy', { name: change.by }),
                change.at && formatDate(change.at, { dateStyle: 'short', timeStyle: 'short' }), change.reason,
              ].filter(Boolean).join(' · ')}
            </Typography>
            {change.before && (
              <Box sx={{ mt: 0.5 }}>
                <Typography variant="body2" sx={{ fontWeight: 570 }}>{t('ultrateam.task.before')}</Typography>
                <Texts {...change.before} />
              </Box>
            )}
          </li>
        ))}
      </Stack>
    </Fold>
  );
}

function NewText({ task, isOwnerWorking, busy, onSave, onClose }: {
  task: UltrateamViewTask; isOwnerWorking: boolean; busy: boolean; onSave: (to: NewState) => Promise<void>; onClose: () => void;
}) {
  const { t } = useI18n();
  const { problem = task.title, acceptance = '' } = task;
  const [text, setText] = useState(problem);
  const [doneWhen, setDoneWhen] = useState(acceptance);
  const followsText = acceptance.endsWith(problem);
  const save = () => {
    const to: NewState = { ...(text.trim() !== problem ? { text: text.trim() } : {}), ...(doneWhen.trim() !== acceptance ? { acceptance: doneWhen.trim() } : {}) };
    if (Object.keys(to).length === 0) onClose(); else void onSave(to);
  };
  const what = task.column === 'done' ? t('ultrateam.task.textDone')
    : task.column === 'review' ? t('ultrateam.task.textHandedIn')
      : isOwnerWorking ? t('ultrateam.task.textWorking', { name: task.assignee! }) : undefined;
  return (
    <Stack component="form" aria-label={t('ultrateam.task.changeText')} spacing={1.5} onSubmit={(event) => { event.preventDefault(); save(); }}>
      <Field autoFocus size="small" multiline minRows={3} label={t('ultrateam.task.what')} help={what} value={text} onChange={(event) => setText(event.target.value)} />
      {!followsText && <Field size="small" multiline minRows={2} label={t('ultrateam.task.acceptance')} value={doneWhen} onChange={(event) => setDoneWhen(event.target.value)} />}
      <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end' }}>
        <QuietButton onClick={onClose}>{t('ultrateam.member.cancel')}</QuietButton>
        <MainButton type="submit" disabled={busy || !text.trim() || (!followsText && !doneWhen.trim())}>{t('ultrateam.settings.save')}</MainButton>
      </Stack>
    </Stack>
  );
}

function NewOwner({ team, task, machines, onChoose, onClose }: {
  team: UltrateamView; task: UltrateamViewTask; machines: TeamMachines; onChoose: (name: string | null) => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const others = team.members.filter((member) => canTakeWork(member) && member.name !== task.assignee);
  const { choices } = useModelChoices([TEAM_MACHINE, ...others.map((member) => member.machineId ?? TEAM_MACHINE)], machines);
  const aiOf = ({ outside, model, machineId }: UltrateamViewMember) => (outside ? OUTSIDE_PROGRAMS[outside]
    : model ? choices[machineId ?? TEAM_MACHINE]?.find(({ id }) => id === model)?.name ?? model : t('ultrateam.member.modelDefault'));
  return (
    <Box role="group" aria-label={t('ultrateam.task.give')}>
      <Typography variant="body2" sx={{ fontWeight: 570 }}>{t('ultrateam.task.give')}</Typography>
      {others.map((member) => (
        <ItemRow key={member.name} primary={member.name} secondary={`${t(`ultrateam.role.${member.role}`)} · ${aiOf(member)}`} onSelect={() => onChoose(member.name)} />
      ))}
      {task.assignee && <ItemRow primary={t('ultrateam.task.toNobody')} onSelect={() => onChoose(null)} />}
      <Stack direction="row" sx={{ justifyContent: 'flex-end' }}><QuietButton onClick={onClose}>{t('ultrateam.member.cancel')}</QuietButton></Stack>
    </Box>
  );
}

/**
 * What a person can change about the tasks a team already has (#1918): the text, who has it, and whether it is still to
 * be done, each with Undo. The board places the parts: `menu` and `form` at each task, `about` in its details, `rest` once.
 */
export function useTaskChanges({ team, act, busy, machines }: TaskChangesProps) {
  const { t, formatNumber } = useI18n();
  const [open, setOpen] = useState<{ taskId: string; what: 'text' | 'owner' } | null>(null);
  const [justChanged, setJustChanged] = useState<JustChanged[]>([]);
  const close = () => setOpen(null);
  const wholeJob = team.tasks.find(({ taskId }) => taskId === ULTRATEAM_GOAL_TASK);
  const isLive = team.status === 'working' || team.status === 'paused';
  const isJobOpen = isLive && (wholeJob?.column === 'todo' || wholeJob?.column === 'doing');

  const change = async (taskId: string, to: NewState, message: string, back: JustChanged['back']) => {
    if (!await act({ action: 'change-task', taskId, ...to })) return;
    close();
    setJustChanged((now) => [...now, { id: `${taskId}-${Date.now()}`, message, taskId, back }]);
  };
  const forget = (id: string) => setJustChanged((now) => now.filter((one) => one.id !== id));
  const undo = ({ id, taskId, back }: JustChanged) => {
    forget(id);
    const made = back === 'the new task' ? team.tasks.filter(({ madeFrom }) => madeFrom === taskId).at(-1)?.taskId : undefined;
    if (back !== 'the new task') void act({ action: 'change-task', taskId, ...back });
    else if (made) void act({ action: 'change-task', taskId: made, takenBack: true });
  };

  const actionsOf = (task: UltrateamViewTask): Array<{ key: string; label: string; onSelect: () => void }> => {
    const { taskId, title, column } = task;
    const isWholeJob = taskId === ULTRATEAM_GOAL_TASK;
    if (isWholeJob ? !isLive || column === 'done' : !isJobOpen) return [];
    return [
      { key: 'text', label: t('ultrateam.task.changeText'), onSelect: () => setOpen({ taskId, what: 'text' }) },
      ...(isWholeJob || column === 'done' ? [] : [
        { key: 'owner', label: t('ultrateam.task.give'), onSelect: () => setOpen({ taskId, what: 'owner' }) },
        { key: 'take-back', label: t('ultrateam.task.takeBack'), onSelect: () => { void change(taskId, { takenBack: true }, t('ultrateam.task.wasTakenBack', { task: title }), { takenBack: false }); } },
      ]),
    ];
  };

  const menu = (task: UltrateamViewTask): ReactNode => <MoreMenu label={t('agentPage.more', { name: task.title })} items={actionsOf(task) satisfies MoreMenuItem[]} />;

  const form = (task: UltrateamViewTask): ReactNode => {
    if (open?.taskId !== task.taskId || actionsOf(task).length === 0) return null;
    const { taskId, title, assignee, problem, acceptance, column } = task;
    return (
      <Box sx={{ my: 1 }}>
        {open.what === 'text' ? (
          <NewText
            task={task}
            isOwnerWorking={column === 'doing' && team.members.some(({ name, state }) => name === assignee && state === 'working')}
            busy={busy}
            onClose={close}
            onSave={(to) => (column === 'done'
              ? change(taskId, to, t('ultrateam.task.madeNew', { task: (to.text ?? title).split('\n')[0] }), 'the new task')
              : change(taskId, to, t('ultrateam.task.textChanged', { task: title }), { text: problem, acceptance }))}
          />
        ) : (
          <NewOwner
            team={team}
            task={task}
            machines={machines}
            onClose={close}
            onChoose={(name) => { void change(taskId, { name }, name ? t('ultrateam.task.given', { name, task: title }) : t('ultrateam.task.givenNobody', { task: title }), { name: assignee ?? null }); }}
          />
        )}
      </Box>
    );
  };

  const about = (task: UltrateamViewTask): ReactNode => (
    <>
      {task.madeFrom && <Typography variant="body2" color="textSecondary">{t('ultrateam.task.madeFrom', { task: task.madeFrom })}</Typography>}
      <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', ml: -1 }}>
        {actionsOf(task).map(({ key, label, onSelect }) => <QuietButton key={key} disabled={busy} onClick={onSelect}>{label}</QuietButton>)}
      </Stack>
      {task.changes && task.changes.length > 0 && <History changes={task.changes} />}
    </>
  );

  const rest: ReactNode = (
    <>
      {team.takenBack && team.takenBack.length > 0 && (
        <Fold title={t('ultrateam.task.takenBackTasks', { count: formatNumber(team.takenBack.length) })}>
          {team.takenBack.map((task) => (
            <ItemRow
              key={task.taskId}
              primary={task.title}
              secondary={task.taskId}
              trailing={isJobOpen && <QuietButton disabled={busy} onClick={() => { void act({ action: 'change-task', taskId: task.taskId, takenBack: false }); }}>{t('ui.bringBack')}</QuietButton>}
            />
          ))}
        </Fold>
      )}
      <UndoToast items={justChanged.map((one) => ({ id: one.id, message: one.message, onUndo: () => undo(one) }))} onDismiss={forget} />
    </>
  );

  return { menu, form, about, rest };
}
