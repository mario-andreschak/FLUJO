import type { FleetLinkRecord, FleetProblem } from '@/shared/types/fleet';
import { createLogger } from '@/utils/logger';
import { recordFleetEvent } from './events';
import { linkName } from './links';
import { mutateLinks } from './linkStore';
import { installState } from './store';

const log = createLogger('backend/services/fleet/reachReports');

/**
 * What the activity list says about reaching a linked machine. A machine no route reaches is reported once, and once
 * more when it answers again ("can be reached again"), however often the Fleet page, the open lines or the relays
 * try it in between. Whether it is away is kept in links.json (`unreachableSince`), so a restart neither repeats the
 * first line nor loses the second. Every other problem with a machine is reported once until the machine answers.
 */

interface Away {
  away: boolean;
  /** The link this applies to: linking the machine again starts afresh. */
  pairedAt: string;
}

interface ReportState {
  away: Map<string, Away>;
  reported: Map<string, Set<string>>;
}

const shared = (): ReportState => installState<ReportState>('reachReports', () => ({ away: new Map(), reported: new Map() }));

function isAway(link: FleetLinkRecord): boolean {
  const known = shared().away.get(link.machineId);
  return known && known.pairedAt === link.pairedAt ? known.away : Boolean(link.unreachableSince);
}

function saveAway(link: FleetLinkRecord, since: string | undefined): void {
  void mutateLinks(links => ({
    links: links.map(entry => {
      if (entry.machineId !== link.machineId || entry.pairedAt !== link.pairedAt) return entry;
      const next = { ...entry };
      if (since) next.unreachableSince = since;
      else delete next.unreachableSince;
      return next;
    }),
    result: undefined,
  })).catch(error => log.warn(`Could not save whether ${link.machineId} can be reached`, error));
}

/**
 * Reports a problem reaching `link` on the activity list. `away`: no route reached the machine at all, so it is
 * reported once until it answers again.
 */
export function reportLinkProblem(link: FleetLinkRecord, problem: FleetProblem, away: boolean): void {
  const state = shared();
  if (away) {
    if (isAway(link)) return;
    state.away.set(link.machineId, { away: true, pairedAt: link.pairedAt });
    saveAway(link, problem.at);
  } else {
    const key = `${problem.code}:${problem.message}`;
    const reported = state.reported.get(link.machineId) ?? new Set<string>();
    if (reported.has(key)) return;
    reported.add(key);
    state.reported.set(link.machineId, reported);
  }
  recordFleetEvent({ kind: 'problem', machineId: link.machineId, text: `${linkName(link)}: ${problem.message}`, problem });
}

/** `link`'s machine answered: its problems may be reported again, and a machine that was away is reported back. */
export function reportLinkReached(link: FleetLinkRecord): void {
  const state = shared();
  state.reported.delete(link.machineId);
  if (!isAway(link)) return;
  state.away.set(link.machineId, { away: false, pairedAt: link.pairedAt });
  saveAway(link, undefined);
  recordFleetEvent({ kind: 'machine.reachable', machineId: link.machineId, text: `${linkName(link)} can be reached again.` });
}
