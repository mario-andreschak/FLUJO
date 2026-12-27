'use client';

import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import { Field, type FieldProps, Fold, ItemRow, MainButton, MoreMenu, type MoreMenuItem, QuietButton, Reason, UndoToast } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useKeptHere } from '@/frontend/hooks/useKeptHere';
import type { Translator } from '@/frontend/i18n/core';
import { useFocusNext } from '@/frontend/hooks/useFocusNext';
import { closeOnEscape } from '@/frontend/utils/closeOnEscape';
import {
  ULTRATEAM_GOAL_TASK, repeatsText, type UltrateamAction, type UltrateamTaskChange, type UltrateamView, type UltrateamViewMember, type UltrateamViewTask,
} from '@/shared/types/ultrateam';
import { readTask } from './api';
import { HandIn } from './HandIn';
import { LeadMessage } from './LeadMessage';
import { isTeamLive } from './teamText';
import { TEAM_MACHINE, useModelChoices } from './useModelChoices';
import type { Act, TeamMachines } from './useTeam';
import { reasonOf } from '@/frontend/utils/request';

type NewState = Omit<Extract<UltrateamAction, { action: 'change-task' }>, 'action' | 'taskId'>;
/** What was just changed, and what Undo makes of it. */
interface JustChanged { id: string; message: string; taskId: string; back: NewState }

interface Texts { problem: string; acceptance: string }
/** A text being changed: as the task had it when the person began, and as they wrote it so far. `isPutAway`: its form is closed. */
interface Draft { given: Texts; written: Texts; isPutAway?: boolean }
/** The text the person is typing in, and where in it. */
interface Typing { name: string; start: number; end: number }

export interface TaskChangesProps { team: UltrateamView; act: Act; busy: boolean; machines: TeamMachines }

const OUTSIDE_PROGRAMS: Record<NonNullable<UltrateamViewMember['outside']>, string> = { claude: 'Claude Code', codex: 'Codex' };
const canTakeWork = ({ role, state }: UltrateamViewMember) => role !== 'reviewer' && state !== 'retired' && state !== 'stopped';

const problemName = (taskId: string) => `${taskId}/problem`;
const textsOf = ({ title, problem = title, acceptance = '' }: UltrateamViewTask): Texts => ({ problem, acceptance });

function whatOf(change: UltrateamTaskChange, t: Translator): string {
  return [...change.what.map((what) => {
    if (what !== 'assignee') return what === 'given_out' ? '' : t(`ultrateam.task.changed.${what}`);
    return change.assignee ? t('ultrateam.task.changed.assignee', { name: change.assignee }) : t('ultrateam.task.changed.nobody');
  }), change.countsAgain && t('ultrateam.task.changed.countsAgain')].filter(Boolean).join(', ');
}

function EarlierText({ problem, acceptance }: Texts) {
  const { t } = useI18n();
  return (
    <>
      <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{problem}</Typography>
      {acceptance !== problem && <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{t('ultrateam.task.acceptance')}: {acceptance}</Typography>}
    </>
  );
}

/** Every change of a task, read when the person opens it: it can be long, and the board is read again and again. */
function History({ teamId, taskId, changedAt, machines }: { teamId: string; taskId: string; changedAt: number; machines: TeamMachines }) {
  const { t, formatDate } = useI18n();
  const { place, teamMachineName } = machines;
  const [read, setRead] = useState<{ changes: UltrateamTaskChange[]; problem?: string }>({ changes: [] });
  useEffect(() => {
    let isCurrent = true;
    readTask(teamId, taskId, place).then(
      (task) => { if (isCurrent) setRead({ changes: task?.changes ?? [] }); },
      (error) => { if (isCurrent) setRead({ changes: [], problem: reasonOf(error) }); },
    );
    return () => { isCurrent = false; };
  }, [teamId, taskId, place, changedAt]);
  const makerOf = ({ by }: UltrateamTaskChange) => {
    if (!by) return undefined;
    if (by.kind === 'member') return t('ultrateam.task.changedBy', { name: by.name });
    if (by.kind === 'chat') return t('ultrateam.task.changedByChat');
    const machine = by.kind === 'machine' ? by.name : place.machineId && teamMachineName;
    return machine ? t('ultrateam.task.changedFrom', { machine }) : t('ultrateam.task.changedByYou');
  };
  if (read.problem) return <Typography component="div" variant="body2" color="error"><Reason>{read.problem}</Reason></Typography>;
  return (
    <Stack component="ul" spacing={1} sx={{ listStyle: 'none', m: 0, p: 0, overflowWrap: 'anywhere' }}>
      {read.changes.map((change, index) => (
        <li key={read.changes.length - index}>
          <Typography variant="body2" color="textSecondary">
            {[whatOf(change, t), makerOf(change), change.at && formatDate(change.at, { dateStyle: 'short', timeStyle: 'short' }), change.reason].filter(Boolean).join(' · ')}
          </Typography>
          {(change.before || change.testsBefore) && (
            <Box sx={{ mt: 0.5 }}>
              <Typography variant="body2" sx={{ fontWeight: 570 }}>{t('ultrateam.task.before')}</Typography>
              {change.before && <EarlierText {...change.before} />}
              {change.testsBefore && <Typography variant="body2">{t('ultrateam.task.testsBefore', { tests: change.testsBefore.join(' · ') || t('ultrateam.task.noTests') })}</Typography>}
            </Box>
          )}
        </li>
      ))}
    </Stack>
  );
}

/** One of the two texts. The person goes on where they were typing when the card moves to another column and is built anew. */
function WrittenText({ name, typingRef, onWrite, ...field }: Omit<FieldProps, 'name' | 'onSelect' | 'onBlur' | 'onChange'> & {
  name: string; typingRef: RefObject<Typing | null>; onWrite: (text: string) => void;
}) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const typing = typingRef.current;
    if (typing?.name !== name) return;
    inputRef.current?.focus();
    inputRef.current?.setSelectionRange(typing.start, typing.end);
  }, [name, typingRef]);
  return (
    <Field
      {...field}
      size="small"
      multiline
      inputRef={inputRef}
      onChange={(event) => onWrite(event.target.value)}
      onSelect={() => { typingRef.current = { name, start: inputRef.current!.selectionStart, end: inputRef.current!.selectionEnd }; }}
      onBlur={() => { typingRef.current = null; }}
    />
  );
}

function NewText({ task, draft: { given, written }, typingRef, isOwnerWorking, busy, onWrite, onSave, onClose, onPutAway }: {
  task: UltrateamViewTask; draft: Draft; typingRef: RefObject<Typing | null>; isOwnerWorking: boolean; busy: boolean;
  onWrite: (written: Texts) => void; onSave: (to: NewState) => void; onClose: () => void; onPutAway: () => void;
}) {
  const { t } = useI18n();
  const { taskId } = task;
  const followsText = repeatsText({ taskId, ...given });
  const save = () => {
    const to: NewState = {
      ...(written.problem !== given.problem ? { text: written.problem.trim() } : {}),
      ...(written.acceptance !== given.acceptance ? { acceptance: written.acceptance.trim() } : {}),
    };
    if (Object.keys(to).length === 0) onClose(); else onSave(to);
  };
  const what = task.column === 'done' ? t('ultrateam.task.textDone')
    : task.column === 'review' ? t('ultrateam.task.textHandedIn')
      : isOwnerWorking ? t('ultrateam.task.textWorking', { name: task.assignee! }) : undefined;
  return (
    <Stack component="form" aria-label={t('ultrateam.task.changeText')} spacing={1.5} onKeyDown={closeOnEscape(onPutAway)} onSubmit={(event) => { event.preventDefault(); save(); }}>
      <WrittenText name={problemName(taskId)} typingRef={typingRef} minRows={3} label={t('ultrateam.task.what')} help={what} value={written.problem} onWrite={(problem) => onWrite({ ...written, problem })} />
      {!followsText && <WrittenText name={`${taskId}/acceptance`} typingRef={typingRef} minRows={2} label={t('ultrateam.task.acceptance')} value={written.acceptance} onWrite={(acceptance) => onWrite({ ...written, acceptance })} />}
      <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end' }}>
        <QuietButton onClick={onClose}>{t('ultrateam.member.cancel')}</QuietButton>
        <MainButton type="submit" disabled={busy || !written.problem.trim() || (!followsText && !written.acceptance.trim())}>{t('ultrateam.task.save')}</MainButton>
      </Stack>
    </Stack>
  );
}

function NewOwner({ team, task, machines, onChoose, onClose }: {
  team: UltrateamView; task: UltrateamViewTask; machines: TeamMachines; onChoose: (name: string | null) => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const [group] = useFocusNext<HTMLDivElement>(true);
  const others = team.members.filter((member) => canTakeWork(member) && member.name !== task.assignee);
  const { choices } = useModelChoices([TEAM_MACHINE, ...others.map((member) => member.machineId ?? TEAM_MACHINE)], machines);
  const aiOf = ({ outside, model, machineId }: UltrateamViewMember) => (outside ? OUTSIDE_PROGRAMS[outside]
    : model ? choices[machineId ?? TEAM_MACHINE]?.find(({ id }) => id === model)?.name ?? model : t('ultrateam.member.modelDefault'));
  return (
    <Box ref={group} tabIndex={-1} role="group" aria-label={t('ultrateam.task.give')} sx={{ outline: 'none' }} onKeyDown={closeOnEscape(onClose)}>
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
 * be done, each with Undo, and what they write to the lead about one. The board places the parts: `menu` and `form` at
 * each task, `about` in its details, `rest` once. What a person is writing is kept outside the task's card: the card
 * is built anew in every column.
 */
export function useTaskChanges({ team, act, busy, machines }: TaskChangesProps) {
  const { t, formatNumber } = useI18n();
  const [drafts = {}, keepDrafts] = useKeptHere<Partial<Record<string, Draft>>>(`team/${team.teamId}/texts`);
  const typingRef = useRef<Typing | null>(null);
  const [giving, setGiving] = useState<string | null>(null);
  const openedWith = useRef<Partial<Record<string, HTMLElement>>>({});
  const [justChanged, setJustChanged] = useState<JustChanged[]>([]);
  const wholeJob = team.tasks.find(({ taskId }) => taskId === ULTRATEAM_GOAL_TASK);
  const isLive = isTeamLive(team);
  const isJobOpen = isLive && (wholeJob?.column === 'todo' || wholeJob?.column === 'doing');

  const write = (taskId: string, draft: Draft | undefined) => keepDrafts((now) => ({ ...now, [taskId]: draft }));
  const startWriting = (task: UltrateamViewTask) => {
    const { given, written } = drafts[task.taskId] ?? { given: textsOf(task), written: textsOf(task) };
    const { length } = written.problem;
    typingRef.current = { name: problemName(task.taskId), start: length, end: length };
    write(task.taskId, { given, written });
  };

  /** A new text for a task that is done makes a new task, and its Undo takes that one back. */
  const change = async ({ taskId, title }: UltrateamViewTask, to: NewState, message: string, back: NewState) => {
    const done = await act({ action: 'change-task', taskId, ...to });
    if (!done) return false;
    const made = done.task && done.task !== taskId ? done.task : undefined;
    setJustChanged((now) => [...now, {
      id: `${taskId}-${Date.now()}`,
      ...(made ? { taskId: made, message: t('ultrateam.task.madeNew', { task: (to.text ?? title).split('\n')[0] }), back: { takenBack: true } } : { taskId, message, back }),
    }]);
    return true;
  };
  const forget = (id: string) => setJustChanged((now) => now.filter((one) => one.id !== id));
  const undo = async ({ id, taskId, back }: JustChanged) => {
    if (await act({ action: 'change-task', taskId, ...back })) forget(id);
  };

  /** The keyboard goes back to the button that opened the form. */
  const goBack = (taskId: string) => openedWith.current[taskId]?.focus();
  const putAway = (taskId: string, close: () => void) => () => { goBack(taskId); close(); };

  const actionsOf = (task: UltrateamViewTask): Array<{ key: string; label: string; onSelect: (button?: HTMLElement) => void }> => {
    const { taskId, title, column } = task;
    const isWholeJob = taskId === ULTRATEAM_GOAL_TASK;
    if (isWholeJob ? !isLive || column === 'done' : !isJobOpen) return [];
    return [
      { key: 'text', label: t('ultrateam.task.changeText'), onSelect: (button) => { if (!drafts[taskId] || drafts[taskId].isPutAway) { openedWith.current[taskId] = button; startWriting(task); } } },
      ...(isWholeJob || column === 'done' ? [] : [
        { key: 'owner', label: t('ultrateam.task.give'), onSelect: (button?: HTMLElement) => { openedWith.current[taskId] = button; setGiving(taskId); } },
        { key: 'take-back', label: t('ultrateam.task.takeBack'), onSelect: () => { void change(task, { takenBack: true }, t('ultrateam.task.wasTakenBack', { task: title }), { takenBack: false }); } },
      ]),
    ];
  };

  const menu = (task: UltrateamViewTask): ReactNode => <MoreMenu label={t('agentPage.more', { name: task.title })} items={actionsOf(task) satisfies MoreMenuItem[]} />;

  const form = (task: UltrateamViewTask): ReactNode => {
    const { taskId, title, assignee, column } = task;
    const draft = drafts[taskId]?.isPutAway ? undefined : drafts[taskId];
    const isGiving = giving === taskId;
    if ((!draft && !isGiving) || actionsOf(task).length === 0) return null;
    const saveText = async (to: NewState) => {
      goBack(taskId);
      const { problem, acceptance } = textsOf(task);
      const back = to.text === undefined ? { acceptance } : { text: problem, acceptance };
      if (await change(task, to, t('ultrateam.task.textChanged', { task: title }), back)) write(taskId, undefined);
    };
    const giveTo = async (name: string | null) => {
      goBack(taskId);
      const message = name ? t('ultrateam.task.given', { name, task: title }) : t('ultrateam.task.givenNobody', { task: title });
      if (await change(task, { name }, message, { name: assignee ?? null })) setGiving(null);
    };
    return (
      <Stack spacing={1.5} sx={{ my: 1 }}>
        {isGiving && <NewOwner team={team} task={task} machines={machines} onClose={putAway(taskId, () => setGiving(null))} onChoose={(name) => { void giveTo(name); }} />}
        {draft && (
          <NewText
            task={task}
            draft={draft}
            typingRef={typingRef}
            isOwnerWorking={column === 'doing' && team.members.some(({ name, state }) => name === assignee && state === 'working')}
            busy={busy}
            onWrite={(written) => write(taskId, { ...draft, written })}
            onSave={(to) => { void saveText(to); }}
            onClose={putAway(taskId, () => write(taskId, undefined))}
            onPutAway={putAway(taskId, () => write(taskId, { ...draft, isPutAway: true }))}
          />
        )}
      </Stack>
    );
  };

  const about = (task: UltrateamViewTask): ReactNode => (
    <>
      {task.madeFrom && <Typography variant="body2" color="textSecondary">{t('ultrateam.task.madeFrom', { task: task.madeFrom })}</Typography>}
      <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', ml: -1 }}>
        {actionsOf(task).map(({ key, label, onSelect }) => <QuietButton key={key} size="small" disabled={busy && key === 'take-back'} onClick={(event) => onSelect(event.currentTarget)}>{label}</QuietButton>)}
      </Stack>
      {task.handedIn && <HandIn key={task.handedIn} teamId={team.teamId} taskId={task.taskId} place={machines.place} />}
      {task.changedAt && <Fold title={t('ultrateam.task.changes')}><History teamId={team.teamId} taskId={task.taskId} changedAt={task.changedAt} machines={machines} /></Fold>}
      {isLive && (
        <LeadMessage act={act} busy={busy} teamId={team.teamId} taskId={task.taskId} />
      )}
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
      <UndoToast items={justChanged.map((one) => ({ id: one.id, message: one.message, onUndo: () => { void undo(one); } }))} onDismiss={forget} />
    </>
  );

  return { menu, form, about, rest };
}
