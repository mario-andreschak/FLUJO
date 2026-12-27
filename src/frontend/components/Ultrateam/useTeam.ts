import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { isAway } from '@/frontend/components/Fleet/problemWords';
import { useInterval } from '@/frontend/hooks/timing';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { serverNow } from '@/frontend/services/serverClock';
import { getSelectedWorkspace } from '@/frontend/utils/workspaceSelection';
import type { FleetErrorCode, FleetMachineView } from '@/shared/types/fleet';
import type { UltrateamAction, UltrateamView } from '@/shared/types/ultrateam';
import { actOnTeam, readEventsPage, readLinkedMachines, readTeam, type TeamMachine, type TeamPlace, type TeamRead } from './api';
import { messagesOf, type MessageEvent } from './replay';
import { reasonOf, reasonText, RequestError } from '@/frontend/utils/request';

const WORKING_REFRESH_MS = 3_000;
const RESTING_REFRESH_MS = 30_000;
const EVENTS_PER_PAGE = 1_000;

/** Changes the team; false when it did not work (the team view then says why). `task`: the task that was changed or made. */
export type Act = (action: UltrateamAction) => Promise<{ task?: string } | false>;

/** How the team's parts reach the machines: where the team lives, this machine's id, and the name of the team's machine. */
export interface TeamMachines {
  place: TeamPlace;
  thisMachineId?: string;
  teamMachineName: string;
  /** The other machines a member can move to, as the team's machine names them. */
  list: TeamMachine[];
  /** The machines this FLUJO is linked to itself. */
  linkedHere: string[];
}

/**
 * Reads now and after each change of the team. A team in another workspace or on a linked machine cannot tell this
 * window what changed, so it is asked again as long as it is not over.
 */
function useTeamChanges(teamId: string, place: TeamPlace, status: UltrateamView['status'] | undefined, read: () => Promise<boolean>) {
  const working = status === 'working';
  const far = Boolean(place.machineId) || (place.workspace !== undefined && place.workspace !== getSelectedWorkspace());
  useUpToDate(working ? ['teams', 'work'] : ['teams'], read, { of: `${place.machineId}/${place.workspace}/${teamId}`, apartMs: WORKING_REFRESH_MS });
  useInterval(
    () => { if (document.visibilityState === 'visible') void read(); },
    far && working ? WORKING_REFRESH_MS : far && status === 'paused' ? RESTING_REFRESH_MS : null,
  );
}

/** The team's messages: its history is read once, page by page, and then only what is new. */
function useTeamMessages(teamId: string, place: TeamPlace, status: UltrateamView['status'] | undefined) {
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
      if (turn === reading.current) setState((current) => ({ ...current, problem: reasonOf(error) }));
      return false;
    }
  }, [teamId, place]);
  useTeamChanges(teamId, place, status, read);
  useEffect(() => () => { reading.current += 1; }, []);
  return state.teamId === teamId ? state : { teamId, messages: [], problem: null };
}

/**
 * The machines as the team's own machine sees them (#1894): for a team on a linked machine, the machines that machine
 * can place members on, named as it names them (this machine as this machine). Until it answers, only this machine.
 */
function teamMachines(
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

/** Members can move to linked machines, and the talk is drawn by machine; where they cannot be read, every member is here. */
function useLinkedMachines() {
  const [linked, setLinked] = useState<{ thisMachineId?: string; list: FleetMachineView[]; problem: string | null }>({ list: [], problem: null });
  useEffect(() => {
    let isCurrent = true;
    void Promise.resolve().then(() => readLinkedMachines()).then(
      ({ thisMachineId, machines }) => { if (isCurrent) setLinked({ thisMachineId, list: machines, problem: null }); },
      (error) => { if (isCurrent) setLinked({ list: [], problem: reasonOf(error) }); },
    );
    return () => { isCurrent = false; };
  }, []);
  return linked;
}

const isMachineAway = (error: unknown) => error instanceof RequestError && isAway(error.code as FleetErrorCode);

/** One AI team (#1870) as it is now, its messages, and what a person can change about it. */
export function useTeam({ teamId, workspace, machineId, onChanged }: { teamId: string; workspace?: string; machineId?: string; onChanged?: (team: UltrateamView) => void }) {
  const { t } = useI18n();
  const place = useMemo<TeamPlace>(() => ({ workspace, machineId }), [workspace, machineId]);
  const [read, setRead] = useState<{ of: string; answer: TeamRead; at: number } | null>(null);
  const [readProblem, setReadProblem] = useState<{ text: string; isAway: boolean } | null>(null);
  const [actionProblem, setActionProblem] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const reading = useRef(0);
  const linked = useLinkedMachines();
  const answer = read?.of === teamId ? read.answer : null;
  const team = answer?.team ?? null;

  const load = useCallback(() => {
    const turn = ++reading.current;
    return Promise.resolve().then(() => readTeam(teamId, place)).then(
      (next) => {
        if (turn !== reading.current) return true;
        setRead({ of: teamId, answer: next, at: serverNow() });
        setReadProblem(null);
        return true;
      },
      (error) => {
        if (turn === reading.current) setReadProblem({ text: reasonOf(error), isAway: isMachineAway(error) });
        return false;
      },
    );
  }, [teamId, place]);
  useTeamChanges(teamId, place, team?.status, load);
  useEffect(() => () => { reading.current += 1; }, []);
  const { messages, problem: historyProblem } = useTeamMessages(teamId, place, team?.status);
  const machines = useMemo(() => teamMachines(place, linked, t('ultrateam.member.thisMachine'), answer?.machines), [place, linked, t, answer?.machines]);

  const act = useCallback<Act>(async (action) => {
    reading.current += 1;
    setIsBusy(true);
    setActionProblem(null);
    try {
      const { team: changed, task } = await actOnTeam(teamId, action, place);
      reading.current += 1;
      setRead((now) => ({ of: teamId, at: serverNow(), answer: { ...(now?.of === teamId ? now.answer : {}), team: changed } }));
      onChanged?.(changed);
      if (action.action === 'resume' && changed.status === 'stopped') {
        setActionProblem(reasonText(t('ultrateam.action.staysStopped')));
        return false;
      }
      return { task };
    } catch (error) {
      setActionProblem(isMachineAway(error) ? reasonText(t('fleet.away', { machine: machines.teamMachineName })) : reasonOf(error));
      return false;
    } finally { setIsBusy(false); }
  }, [teamId, place, onChanged, machines.teamMachineName, t]);

  return {
    team,
    messages,
    machines,
    machinesProblem: linked.problem ?? (machineId ? answer?.machinesProblem ?? null : null),
    /** The team's machine does not answer: when it was read last, if ever, and what exactly went wrong. */
    away: readProblem?.isAway ? { since: read?.of === teamId ? read.at : undefined, details: readProblem.text.trim() } : undefined,
    readProblem: readProblem?.text,
    historyProblem,
    actionProblem,
    forgetActionProblem: () => setActionProblem(null),
    act,
    isBusy,
  };
}
