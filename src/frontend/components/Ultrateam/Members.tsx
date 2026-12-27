'use client';

import { useMemo, useState } from 'react';
import { Alert, Box, Stack, Typography } from '@mui/material';
import { Field, Fold, MainButton, QuietButton, Reason, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useFocusNext } from '@/frontend/hooks/useFocusNext';
import { closeOnEscape } from '@/frontend/utils/closeOnEscape';
import type { UltrateamModelChoice, UltrateamView, UltrateamViewMember } from '@/shared/types/ultrateam';
import OpenMemberChat, { machineOf } from './OpenMemberChat';
import Seat, { type SeatValue } from './Seat';
import { MEMBER_STATES, isTeamLive, lastErrorWords, memberState } from './teamText';
import { TEAM_MACHINE, useModelChoices } from './useModelChoices';
import type { Act, TeamMachines } from './useTeam';

interface MembersProps { team: UltrateamView; act: Act; busy: boolean; machines: TeamMachines }

function MemberTitle({ team, member, machines }: { team: UltrateamView; member: UltrateamViewMember; machines: TeamMachines }) {
  const { t } = useI18n();
  const now = memberState(team, member);
  const state = MEMBER_STATES[now];
  const word = t(`ultrateam.member.${now}`);
  return (
    <Box component="span" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
      {member.name}
      <Typography component="span" variant="body2" color="textSecondary" sx={{ display: 'block' }}>
        {[t(`ultrateam.role.${member.role}`), member.outside && t('ultrateam.member.outside', { program: member.outside }), machineOf(member, machines)].filter(Boolean).join(' · ')}
      </Typography>
      {state ? <StatusLabel state={state} label={word} /> : <Typography component="span" variant="body2" color="textSecondary">{word}</Typography>}
    </Box>
  );
}

function Member({ team, member, choices, machines, act, busy }: MembersProps & { member: UltrateamViewMember; choices: UltrateamModelChoice[] }) {
  const { t, formatNumber } = useI18n();
  const isEditable = isTeamLive(team) && member.state !== 'retired';
  const { name, model = '', effort = '', machineId = TEAM_MACHINE, usage, unread, failures, formerOccupants, lastError, outside, instructions } = member;
  const numbers = [
    t('ultrateam.member.turns', { count: member.turns }),
    usage && t('ultrateam.member.tokens', { input: formatNumber(usage.inputTokens), output: formatNumber(usage.outputTokens) }),
    unread > 0 && t('ultrateam.member.unread', { count: unread }),
    failures && t('ultrateam.member.failures', { count: failures }),
    formerOccupants?.length && t('ultrateam.member.formerAgents', { count: formerOccupants.length }),
  ].filter(Boolean).join(' · ');
  const set = (change: Partial<SeatValue>) => {
    void act({ action: 'set-member', name, ...Object.fromEntries(Object.entries(change).map(([key, value]) => [key, value || null])) });
  };
  return (
    <Box component="li" aria-label={name} data-member={name}>
      <Fold defaultOpen={member.state === 'failed'} title={<MemberTitle team={team} member={member} machines={machines} />}>
        <Stack spacing={1.5} sx={{ pl: 3 }}>
          {lastError && <Alert severity={member.state === 'failed' ? 'error' : 'warning'}><Reason says={lastErrorWords(member, machineOf(member, machines), t)}>{lastError}</Reason></Alert>}
          <Typography variant="body2" color="textSecondary">{numbers}</Typography>
          {instructions && <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{instructions}</Typography>}
          {!outside && isEditable && <Seat value={{ model, effort, machineId }} choices={choices} machines={machines} disabled={busy} onChange={set} />}
          {!outside && !isEditable && (model || effort) && (
            <Typography variant="body2" color="textSecondary">{[choices.find((choice) => choice.id === model)?.name ?? model, effort].filter(Boolean).join(' · ')}</Typography>
          )}
          <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', ml: -1 }}>
            <OpenMemberChat member={member} machines={machines} />
            {isEditable && <QuietButton size="small" disabled={busy} onClick={() => { void act({ action: 'replace-member', name }); }}>{t('ultrateam.member.replace')}</QuietButton>}
            {isEditable && !['stopped', 'done', 'failed'].includes(member.state) && (
              <QuietButton size="small" disabled={busy} onClick={() => { void act({ action: 'stop-member', member: name }); }}>{t('ultrateam.action.stopMember', { name })}</QuietButton>
            )}
            {isEditable && member.role === 'builder' && <QuietButton size="small" disabled={busy} onClick={() => { void act({ action: 'retire-member', name }); }}>{t('ultrateam.member.retire')}</QuietButton>}
          </Stack>
          {isEditable && (
            <Typography variant="body2" color="textSecondary">{t('ultrateam.member.replaceHint')}{member.role === 'builder' && ` ${t('ultrateam.member.retireHint')}`}</Typography>
          )}
        </Stack>
      </Fold>
    </Box>
  );
}

const EMPTY_SEAT: SeatValue = { model: '', effort: '', machineId: TEAM_MACHINE };

function AddBuilder({ choices, machines, act, busy, onMachine, onClose }: Omit<MembersProps, 'team'> & {
  choices: Record<string, UltrateamModelChoice[]>;
  onMachine: (machineId: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [seat, setSeat] = useState(EMPTY_SEAT);
  const [instructions, setInstructions] = useState('');
  const add = async () => {
    const { model, effort, machineId } = seat;
    const isAdded = await act({
      action: 'add-member',
      member: {
        name: name.trim(), role: 'builder', ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(machineId ? { machineId } : {}),
        ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
      },
    });
    if (isAdded) onClose();
  };
  return (
    <Stack component="form" aria-label={t('ultrateam.member.addTitle')} spacing={1.5} onKeyDown={closeOnEscape(onClose)} onSubmit={(event) => { event.preventDefault(); void add(); }}>
      <Field autoFocus size="small" label={t('ultrateam.member.name')} help={t('ultrateam.member.addHint')} value={name} onChange={(event) => setName(event.target.value)} />
      <Seat
        value={seat}
        choices={choices[seat.machineId] ?? []}
        machines={machines}
        onChange={(change) => { setSeat((now) => ({ ...now, ...change })); if (change.machineId !== undefined) onMachine(change.machineId); }}
      />
      <Field size="small" multiline minRows={2} label={t('ultrateam.member.instructions')} value={instructions} onChange={(event) => setInstructions(event.target.value)} />
      <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end' }}>
        <QuietButton onClick={onClose}>{t('ultrateam.member.cancel')}</QuietButton>
        <MainButton type="submit" disabled={busy || !name.trim()}>{t('ultrateam.member.addConfirm')}</MainButton>
      </Stack>
    </Stack>
  );
}

/** Who is in the team: each member's AI and machine, what went wrong, and a fresh agent in its place (#1880, #1889). */
export default function Members({ team, machinesProblem, ...rest }: MembersProps & { machinesProblem: string | null }) {
  const { t } = useI18n();
  const { machines } = rest;
  const [isAdding, setIsAdding] = useState(false);
  const [addButton, focusAddButton] = useFocusNext();
  const [newOn, setNewOn] = useState(TEAM_MACHINE);
  const machineIds = useMemo(() => [TEAM_MACHINE, newOn, ...team.members.map(({ machineId }) => machineId ?? TEAM_MACHINE)], [team.members, newOn]);
  const { choices, problems } = useModelChoices(machineIds, machines);
  const isLive = isTeamLive(team);
  return (
    <Stack spacing={1}>
      {machinesProblem && <Alert severity="warning"><Reason says={t('ultrateam.member.machinesFailed')}>{machinesProblem}</Reason></Alert>}
      {Object.entries(problems).map(([machineId, problem]) => problem && <Alert key={machineId} severity="warning"><Reason says={t('ultrateam.member.modelsFailed')}>{problem}</Reason></Alert>)}
      {isLive && <Typography variant="body2" color="textSecondary">{t('ultrateam.member.nextTurn')}</Typography>}
      <Box component="ul" aria-label={t('ultrateam.members')} sx={{ listStyle: 'none', m: 0, p: 0 }}>
        {team.members.map((member) => <Member key={member.name} team={team} member={member} choices={choices[member.machineId ?? TEAM_MACHINE] ?? []} {...rest} />)}
      </Box>
      {isLive && (isAdding
        ? <AddBuilder {...rest} choices={choices} onMachine={setNewOn} onClose={() => { setIsAdding(false); focusAddButton(); }} />
        : <div><QuietButton ref={addButton} size="small" sx={{ ml: -1 }} onClick={() => setIsAdding(true)}>{t('ultrateam.member.add')}</QuietButton></div>)}
    </Stack>
  );
}
