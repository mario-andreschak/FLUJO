import type { FleetLinkRecord, FleetProblem } from '@/shared/types/fleet';
import { createLogger } from '@/utils/logger';
import { recordFleetEvent } from './events';
import { linkName } from './links';
import { mutateLinks } from './linkStore';
import { installState } from './store';

const log = createLogger('backend/services/fleet/reachReports');

/**
 * What the activity list says about reaching a linked machine. A machine no route reaches, or one that takes too long
 * to answer, is reported once and once more when it answers again, however often Fleet tries it in between. Those two
 * states are kept separately in links.json, so a slow machine is not shown as away and a restart loses neither line.
 */

interface ReachState {
  active: boolean;
  pairedAt: string;
}

interface ReportState {
  away: Map<string, ReachState>;
  slow: Map<string, ReachState>;
  reported: Map<string, Set<string>>;
}

const shared = (): ReportState => installState<ReportState>('reachReports', () => ({
  away: new Map(),
  slow: new Map(),
  reported: new Map(),
}));

function marked(link: FleetLinkRecord, states: Map<string, ReachState>, saved: boolean): boolean {
  const known = states.get(link.machineId);
  return known && known.pairedAt === link.pairedAt ? known.active : saved;
}

function isAway(link: FleetLinkRecord): boolean {
  return marked(link, shared().away, Boolean(link.unreachableSince));
}

function isSlow(link: FleetLinkRecord): boolean {
  return marked(link, shared().slow, Boolean(link.slowSince));
}

function saveReachState(
  link: FleetLinkRecord,
  change: { unreachableSince?: string | null; slowSince?: string | null },
): void {
  void mutateLinks(links => ({
    links: links.map(entry => {
      if (entry.machineId !== link.machineId || entry.pairedAt !== link.pairedAt) return entry;
      const next = { ...entry };
      if (change.unreachableSince !== undefined) {
        if (change.unreachableSince) next.unreachableSince = change.unreachableSince;
        else delete next.unreachableSince;
      }
      if (change.slowSince !== undefined) {
        if (change.slowSince) next.slowSince = change.slowSince;
        else delete next.slowSince;
      }
      return next;
    }),
    result: undefined,
  })).catch(error => log.warn(`Could not save whether ${link.machineId} answers`, error));
}

/**
 * Reports a problem reaching `link` on the activity list. `away`: no route reached the machine at all, so it is
 * reported once until it answers again. A timeout is kept separately and never counts the machine as away.
 */
export function reportLinkProblem(link: FleetLinkRecord, problem: FleetProblem, away: boolean): void {
  const state = shared();
  if (problem.code === 'PEER_TIMEOUT') {
    if (isSlow(link)) return;
    state.slow.set(link.machineId, { active: true, pairedAt: link.pairedAt });
    saveReachState(link, { slowSince: problem.at });
  } else if (away) {
    if (isAway(link)) return;
    state.away.set(link.machineId, { active: true, pairedAt: link.pairedAt });
    saveReachState(link, { unreachableSince: problem.at });
  } else {
    const key = `${problem.code}:${problem.message}`;
    const reported = state.reported.get(link.machineId) ?? new Set<string>();
    if (reported.has(key)) return;
    reported.add(key);
    state.reported.set(link.machineId, reported);
  }
  recordFleetEvent({ kind: 'problem', machineId: link.machineId, text: `${linkName(link)}: ${problem.message}`, problem });
}

/** `link`'s machine answered: its problems may be reported again, and an away or slow machine is reported back. */
export function reportLinkReached(link: FleetLinkRecord): void {
  const state = shared();
  state.reported.delete(link.machineId);
  const wasAway = isAway(link);
  const wasSlow = isSlow(link);
  if (!wasAway && !wasSlow) return;
  state.away.set(link.machineId, { active: false, pairedAt: link.pairedAt });
  state.slow.set(link.machineId, { active: false, pairedAt: link.pairedAt });
  saveReachState(link, { unreachableSince: null, slowSince: null });
  const recoveredFrom = wasAway ? 'away' : 'slow';
  const text = recoveredFrom === 'slow' ? `${linkName(link)} answers again.` : `${linkName(link)} can be reached again.`;
  recordFleetEvent({ kind: 'machine.reachable', machineId: link.machineId, recoveredFrom, text });
}
