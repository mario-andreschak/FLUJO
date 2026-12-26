'use client';

import { useId, type ReactNode } from 'react';
import { Alert, Box, Button, Stack, Typography } from '@mui/material';
import Spinner from '@/frontend/components/shared/Spinner';
import { DetailsHead, Fold, MoreMenu, QuietButton, Reason, Section, StatusLabel, UndoToast, type MoreMenuItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { lazyEssential } from '@/frontend/lazy';
import type { UltrateamView } from '@/shared/types/ultrateam';
import Board from './Board';
import { LeadMessage } from './LeadMessage';
import Members from './Members';
import Messages from './Messages';
import { TEAM_STATES, canGoOn, isTeamLive, tasksDoneText, teamStatusText } from './teamText';
import { useStopWithUndo } from './useStopWithUndo';
import { useTeam } from './useTeam';

const TalkGraph = lazyEssential(() => import('./TalkGraph'), { name: 'TalkGraph', loading: () => <Spinner /> });

export interface UltrateamTeamViewProps {
  teamId: string;
  /** The team's workspace, when it is not the one this page shows. */
  workspace?: string;
  /** The linked machine that hosts the team; none for a team on this machine. */
  machineId?: string;
  /** Its name stands above it already. */
  isUntitled?: boolean;
  /** Who works there, below its name. */
  about?: ReactNode;
  more?: MoreMenuItem[];
  /** Called after every change, with the team as it is now. */
  onChanged?: (team: UltrateamView) => void;
  onClose?: () => void;
}

/** One AI team in full (#1870): its board, and below it the members, the messages and who talked to whom. */
export function UltrateamTeamView({ teamId, workspace, machineId, isUntitled = false, about, more = [], onChanged, onClose }: UltrateamTeamViewProps) {
  const { t, formatNumber } = useI18n();
  const id = useId();
  const now = useTeam({ teamId, workspace, machineId, onChanged });
  const { team, messages, machines, act, isBusy } = now;
  const name = team ? team.title ?? team.goal : t('ultrateam.card.label');
  const isLive = Boolean(team && isTeamLive(team));
  const { stop, offers, dismiss } = useStopWithUndo(team, act);
  const members = team && t('machines.has.count', { kind: t('ultrateam.members'), count: formatNumber(team.members.length) });
  return (
    <Stack component="section" {...(isUntitled ? { 'aria-label': name } : { 'aria-labelledby': id })} data-ultrateam-view={teamId} spacing={2.5}>
      <DetailsHead
        id={id}
        name={!isUntitled && name}
        about={about ?? (machineId && t('ultrateam.view.onMachine', { machine: machines.teamMachineName }))}
        menu={<MoreMenu label={t('ui.moreOptions')} items={[...(isLive ? [{ key: 'stop', label: t('chat.card.stop'), onSelect: () => { void stop(); } }] : []), ...more]} />}
      >
        {team?.status === 'working' && <Button variant="outlined" color="inherit" disabled={isBusy} onClick={() => { void act({ action: 'pause' }); }}>{t('chat.card.pause')}</Button>}
        {team && canGoOn(team) && <Button variant="outlined" color="inherit" disabled={isBusy} onClick={() => { void act({ action: 'resume' }); }}>{t('chat.card.goOn')}</Button>}
        {onClose && <QuietButton onClick={onClose}>{t('ui.close')}</QuietButton>}
      </DetailsHead>
      <Stack spacing={1}>
        {now.readProblem && <Alert severity="warning"><Reason says={t('ultrateam.card.readFailed')}>{now.readProblem}</Reason></Alert>}
        {now.actionProblem && <Alert severity="error" onClose={now.forgetActionProblem}><Reason says={t('ultrateam.action.failed')}>{now.actionProblem}</Reason></Alert>}
        {now.historyProblem && <Alert severity="warning"><Reason says={t('ultrateam.view.historyFailed')}>{now.historyProblem}</Reason></Alert>}
        {team && <Box aria-live="polite"><StatusLabel state={TEAM_STATES[team.status]} label={teamStatusText(team, t)} detail={tasksDoneText(team, t)} /></Box>}
        {team?.title && <Typography variant="body2" color="textSecondary" sx={{ overflowWrap: 'anywhere' }}>{team.goal}</Typography>}
      </Stack>
      {!team && !now.readProblem && <Spinner />}
      {team && (
        <>
          {team.result && (
            <Section title={t('ultrateam.result')}>
              <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{team.result}</Typography>
            </Section>
          )}
          <Board team={team} act={act} busy={isBusy} machines={machines} />
          {isLive && <LeadMessage act={act} busy={isBusy} teamId={teamId} />}
          <div>
            <Fold title={members}><Members team={team} act={act} busy={isBusy} machines={machines} machinesProblem={now.machinesProblem} /></Fold>
            <Fold title={t('machines.has.count', { kind: t('ultrateam.tab.messages'), count: formatNumber(messages.length) })}><Messages team={team} messages={messages} /></Fold>
            <Fold title={t('ultrateam.graph.label')}><TalkGraph team={team} messages={messages} machines={machines.list} teamMachineName={machines.teamMachineName} /></Fold>
          </div>
        </>
      )}
      <UndoToast items={offers} onDismiss={dismiss} />
    </Stack>
  );
}

export default UltrateamTeamView;
