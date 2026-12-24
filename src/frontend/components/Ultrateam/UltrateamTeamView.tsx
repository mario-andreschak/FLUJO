'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Box, Button, Chip, CircularProgress, Dialog, DialogContent, IconButton, Stack, Tab, Tabs, TextField, Tooltip, Typography } from '@mui/material';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { offerToastPlace } from '@/frontend/components/ui/toastPlace';
import { useInterval } from '@/frontend/hooks/timing';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { getSelectedWorkspace } from '@/frontend/utils/workspaceSelection';
import type { FleetMachineView } from '@/shared/types/fleet';
import type { UltrateamView } from '@/shared/types/ultrateam';
import { actOnTeam, readEventsPage, readLinkedMachines, readTeam, type TeamMachine, type TeamPlace } from './api';
import { BoardTab } from './BoardTab';
import { GraphTab } from './GraphTab';
import { LeadMessage, type Act } from './LeadMessage';
import { MembersTab, type TeamMachines } from './MembersTab';
import { MessagesTab } from './MessagesTab';
import { messagesOf, type MessageEvent } from './replay';

/**
 * One Ultrateam in full (#1870): Members, Board, Messages and a Graph that replays who talked to whom. Opened from the
 * chat's team card, "Teams at work" and the Fleet map; a team on a linked machine (`machineId`) is read and changed
 * through this FLUJO's Fleet routes (#1894). Every failure is shown where it happened.
 */

const WORKING_REFRESH_MS = 3_000;
const RESTING_REFRESH_MS = 30_000;
const EVENTS_PER_PAGE = 1_000;
type TabId = 'members' | 'board' | 'messages' | 'graph';
const TABS: Array<{ id: TabId; label: TranslationKey }> = [
  { id: 'members', label: 'ultrateam.tab.members' },
  { id: 'board', label: 'ultrateam.tab.board' },
  { id: 'messages', label: 'ultrateam.tab.messages' },
  { id: 'graph', label: 'ultrateam.tab.graph' },
];

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const titleId = (teamId: string) => `ultrateam-title-${teamId}`;

export function teamStatusText(team: UltrateamView, t: (key: TranslationKey, params?: Record<string, string | number>) => string): string {
  return team.status === 'paused' && team.pausedBy === 'chat-stopped' ? t('ultrateam.status.pausedChat') : t(`ultrateam.status.${team.status}` as TranslationKey);
}

export function teamStatusColor(status: UltrateamView['status']): 'success' | 'info' | 'warning' | 'default' | 'error' {
  return status === 'working' ? 'success' : status === 'finished' ? 'info' : status === 'paused' ? 'warning' : status === 'failed' ? 'error' : 'default';
}

/** Reads now, and once more when somebody asks while it reads: the answer under way may be older than the change. */
function oneAtATime(read: () => Promise<boolean>): () => Promise<boolean> {
  let reading: Promise<boolean> | undefined;
  let isAsked = false;
  const readAll = async () => {
    let answer: boolean;
    do {
      isAsked = false;
      answer = await read();
    } while (isAsked);
    reading = undefined;
    return answer;
  };
  return () => {
    isAsked = true;
    return reading ??= readAll();
  };
}

/**
 * Reads now and after each change of the team. A host says itself when that is. A team in another workspace or on a
 * linked machine cannot tell this window what changed, so it is asked again as long as it is not over.
 */
function useTeamChanges(
  { teamId, place, host }: ShownTeam, status: UltrateamView['status'] | undefined, read: () => Promise<boolean>,
) {
  const readOnce = useMemo(() => oneAtATime(read), [read]);
  const working = status === 'working';
  const far = Boolean(place.machineId) || (place.workspace !== undefined && place.workspace !== getSelectedWorkspace());
  useUpToDate(host ? [] : working ? ['teams', 'work'] : ['teams'], readOnce, {
    of: `${place.machineId}/${place.workspace}/${teamId} ${host?.version}`, apartMs: WORKING_REFRESH_MS,
  });
  useInterval(
    () => { if (document.visibilityState === 'visible') void readOnce(); },
    far && !host ? (working ? WORKING_REFRESH_MS : status === 'paused' ? RESTING_REFRESH_MS : null) : null,
  );
}

/** The team's messages: its history is read once, page by page, and then only what is new. */
function useTeamMessages(shown: ShownTeam, status: UltrateamView['status'] | undefined) {
  const { teamId, place } = shown;
  const [state, setState] = useState<{ teamId: string; messages: MessageEvent[]; problem: string | null }>({ teamId, messages: [], problem: null });
  const cursor = useRef<{ teamId: string; value: string | null }>({ teamId, value: null });
  const reading = useRef(0);
  const read = useCallback(async () => {
    const turn = ++reading.current;
    try {
      for (let more = true; more;) {
        const from = cursor.current.teamId === teamId ? cursor.current.value : null;
        const page = await readEventsPage(teamId, from, EVENTS_PER_PAGE, place);
        if (turn !== reading.current) return true;
        cursor.current = { teamId, value: page.cursor };
        setState((current) => ({ teamId, messages: messagesOf(page.events, from === null || current.teamId !== teamId ? [] : current.messages), problem: null }));
        more = page.more && page.cursor !== from;
      }
      return true;
    } catch (error) {
      if (turn === reading.current) setState((current) => ({ ...current, problem: errorText(error) }));
      return false;
    }
  }, [teamId, place]);
  useTeamChanges(shown, status, read);
  useEffect(() => () => { reading.current += 1; }, []);
  return state.teamId === teamId ? state : { teamId, messages: [], problem: null };
}

/** A panel that shows the view under its own title and knows when the team changed, so the view asks only then. */
export interface TeamViewHost {
  version: number | undefined;
}

interface ShownTeam {
  teamId: string;
  place: TeamPlace;
  host?: TeamViewHost;
}

export interface UltrateamTeamViewProps {
  teamId: string;
  /** The team's workspace, when it is not the one this page shows. */
  workspace?: string;
  /** The linked machine that hosts the team; none for a team on this machine. */
  machineId?: string;
  /** The tab to start on. */
  initialTab?: TabId;
  onClose?: () => void;
  host?: TeamViewHost;
  /** Called after every change, with the team as it is now. */
  onChanged?: (team: UltrateamView) => void;
}

/**
 * The machines as the team's own machine sees them (#1894): for a team on a linked machine, the machines that machine
 * can place members on, named as it names them (this machine as this machine). Until it answers, only this machine.
 */
export function teamMachines(
  place: TeamPlace, fleet: { thisMachineId?: string; list: FleetMachineView[] }, thisMachine: string, hostMachines?: TeamMachine[],
): TeamMachines {
  const host = place.machineId;
  const linkedHere = fleet.list.map((machine) => machine.machineId);
  if (!host) return { place, thisMachineId: fleet.thisMachineId, teamMachineName: thisMachine, list: fleet.list, linkedHere };
  const here = fleet.thisMachineId ? [{ machineId: fleet.thisMachineId, name: thisMachine }] : [];
  return {
    place,
    thisMachineId: fleet.thisMachineId,
    teamMachineName: fleet.list.find((machine) => machine.machineId === host)?.name ?? host,
    list: (hostMachines ?? here)
      .filter((machine) => machine.machineId !== host)
      .map((machine) => machine.machineId === fleet.thisMachineId ? { machineId: machine.machineId, name: thisMachine } : machine),
    linkedHere,
  };
}

export function UltrateamTeamView({ teamId, workspace, machineId, initialTab = 'members', onClose, onChanged, host }: UltrateamTeamViewProps) {
  const { t } = useI18n();
  const place = useMemo<TeamPlace>(() => ({ workspace, machineId }), [workspace, machineId]);
  const [tab, setTab] = useState<TabId>(initialTab);
  const [team, setTeam] = useState<{ teamId: string; view: UltrateamView; machines?: TeamMachine[]; machinesProblem?: string } | null>(null);
  const [readProblem, setReadProblem] = useState<string | null>(null);
  const [actionProblem, setActionProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [toLead, setToLead] = useState('');
  const [fleet, setFleet] = useState<{ thisMachineId?: string; list: FleetMachineView[]; problem: string | null }>({ list: [], problem: null });
  const view = team?.teamId === teamId ? team.view : null;
  const live = view?.status === 'working' || view?.status === 'paused';

  const load = useCallback(() => Promise.resolve().then(() => readTeam(teamId, place)).then(
    (next) => { setTeam({ teamId, view: next.team, machines: next.machines, machinesProblem: next.machinesProblem }); setReadProblem(null); return true; },
    (error) => { setReadProblem(errorText(error)); return false; },
  ), [teamId, place]);
  useTeamChanges({ teamId, place, host }, view?.status, load);
  useEffect(() => {
    let cancelled = false;
    // Members can move to linked machines and the graph groups them by machine; without Fleet every member is here.
    void Promise.resolve().then(() => readLinkedMachines()).then(
      (answer) => { if (!cancelled) setFleet({ thisMachineId: answer.thisMachineId, list: answer.machines, problem: null }); },
      (error) => { if (!cancelled) setFleet({ list: [], problem: errorText(error) }); },
    );
    return () => { cancelled = true; };
  }, []);
  const hostMachines = team?.teamId === teamId ? team.machines : undefined;
  const machines = useMemo(() => teamMachines(place, fleet, t('ultrateam.member.thisMachine'), hostMachines), [place, fleet, t, hostMachines]);
  const machinesProblem = fleet.problem ?? (machineId && team?.teamId === teamId ? team.machinesProblem ?? null : null);
  const history = useTeamMessages({ teamId, place, host }, view?.status);

  const act = useCallback<Act>(async (action) => {
    setBusy(true);
    setActionProblem(null);
    try {
      const { team: next, task } = await actOnTeam(teamId, action, place);
      setTeam((current) => ({ ...(current?.teamId === teamId ? current : {}), teamId, view: next }));
      onChanged?.(next);
      return { task };
    } catch (error) {
      setActionProblem(t('ultrateam.action.failed', { error: errorText(error) }));
      return false;
    } finally { setBusy(false); }
  }, [teamId, place, onChanged, t]);

  const working = view?.members.filter((member) => member.state === 'working').length ?? 0;
  return (
    <Box data-ultrateam-view={teamId}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
        {!host && <Typography variant="h6" component="h2" id={titleId(teamId)} sx={{ flex: 1, minWidth: 200 }}>
          {view ? (view.title ?? (view.goal.length > 120 ? `${view.goal.slice(0, 119)}…` : view.goal)) : t('ultrateam.card.label')}
        </Typography>}
        {view && <Chip size="small" color={teamStatusColor(view.status)} label={teamStatusText(view, t)} />}
        {machineId && <Chip size="small" variant="outlined" label={t('ultrateam.view.onMachine', { machine: machines.teamMachineName })} />}
        {live && working > 0 && <Chip size="small" variant="outlined" label={t('ultrateam.card.working', { count: working })} />}
        {view?.checklist && <Chip size="small" variant="outlined" label={t('ultrateam.checklist', { summary: view.checklist })} />}
        {view?.status === 'working' && <Button size="small" disabled={busy} onClick={() => { void act({ action: 'pause' }); }}>{t('ultrateam.action.pause')}</Button>}
        {view?.status === 'paused' && <Button size="small" disabled={busy} onClick={() => { void act({ action: 'resume' }); }}>{t('ultrateam.action.resume')}</Button>}
        {live && <Button size="small" color="warning" disabled={busy} onClick={() => { void act({ action: 'stop' }); }}>{t('ultrateam.action.stop')}</Button>}
        {onClose && <Tooltip title={t('ultrateam.view.close')}><IconButton aria-label={t('ultrateam.view.close')} onClick={onClose}><CloseRoundedIcon /></IconButton></Tooltip>}
      </Stack>
      {view && view.title && <Typography variant="body2" color="text.secondary">{t('ultrateam.card.goal', { goal: view.goal })}</Typography>}
      {readProblem && <Alert severity="warning" sx={{ mt: 1 }}>{t('ultrateam.card.readFailed', { error: readProblem })}</Alert>}
      {actionProblem && <Alert severity="error" sx={{ mt: 1 }} onClose={() => setActionProblem(null)}>{actionProblem}</Alert>}
      {history.problem && <Alert severity="warning" sx={{ mt: 1 }}>{t('ultrateam.view.historyFailed', { error: history.problem })}</Alert>}
      {!view && !readProblem && (
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mt: 2 }}><CircularProgress size={18} /><Typography variant="body2">{t('ultrateam.view.loading')}</Typography></Stack>
      )}
      {view && (
        <>
          {live && <LeadMessage act={act} busy={busy} text={toLead} onText={setToLead} />}
          <Tabs variant="scrollable" value={tab} onChange={(_event, next: TabId) => setTab(next)} aria-label={t('ultrateam.card.label')}
            sx={{ borderBottom: 1, borderColor: 'divider', mb: 1.5, ...(host && { '& .MuiTab-root': { minWidth: 0, px: 0.75 } }) }}>
            {TABS.map((entry) => <Tab key={entry.id} value={entry.id} label={t(entry.label)} id={`ultrateam-tab-${entry.id}`} aria-controls={`ultrateam-panel-${entry.id}`} />)}
          </Tabs>
          <Box role="tabpanel" id={`ultrateam-panel-${tab}`} aria-labelledby={`ultrateam-tab-${tab}`}>
            {tab === 'members' && <MembersTab team={view} act={act} busy={busy} machines={machines} machinesProblem={machinesProblem} />}
            {tab === 'board' && <BoardTab team={view} act={act} busy={busy} machines={machines} />}
            {tab === 'messages' && <MessagesTab team={view} messages={history.messages} />}
            {tab === 'graph' && <GraphTab team={view} messages={history.messages} machines={machines.list} teamMachineName={machines.teamMachineName} />}
          </Box>
          {view.result && (
            <>
              <Typography variant="caption" color="text.secondary" component="h3" sx={{ display: 'block', mt: 1.5 }}>{t('ultrateam.result')}</Typography>
              <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', maxHeight: 240, overflow: 'auto' }}>{view.result}</Typography>
            </>
          )}
        </>
      )}
    </Box>
  );
}

/** The team view in a large dialog. */
export function UltrateamTeamDialog({ open, onClose, ...props }: Omit<UltrateamTeamViewProps, 'onClose'> & { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="lg" aria-labelledby={titleId(props.teamId)}>
      <DialogContent>{open && <UltrateamTeamView {...props} onClose={onClose} />}</DialogContent>
      {open && <div ref={offerToastPlace} />}
    </Dialog>
  );
}

export default UltrateamTeamView;
