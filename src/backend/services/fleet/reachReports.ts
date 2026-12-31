import type { FleetLinkRecord, FleetProblem } from '@/shared/types/fleet';
import { createLogger } from '@/utils/logger';
import { tellChangeEverywhere } from '@/utils/workspaceChanges';
import { recordFleetEvent } from './events';
import { linkName } from './links';
import { mutateLinks } from './linkStore';
import { installState } from './store';

const log = createLogger('backend/services/fleet/reachReports');

/**
 * What the activity list says about reaching a linked machine. A machine no route reaches, or one that takes too long
 * to answer, is reported once and once more when it answers again, however often Fleet tries it in between. Those two
 * states are kept separately in links.json, so a slow machine is not shown as away and a restart loses neither line.
 * A slow machine often answers everything but one kind of request, so only that kind says that it answers again.
 */

/** A kind of request that did not time out for this long counts as quick again, also when nobody asked for it. */
const STAYED_QUICK_MS = 30 * 60_000;
/** The kind of request of the line that is kept open between two machines. */
const OPEN_LINE = 'open line';

interface ReachState {
  active: boolean;
  pairedAt: string;
}

interface SlowState extends ReachState {
  /** The kinds of requests that were too slow, and when each was the last time, in the time of `performance.now()`. */
  kinds: Map<string, number>;
}

interface ReportState {
  away: Map<string, ReachState>;
  slow: Map<string, SlowState>;
  reported: Map<string, Set<string>>;
}

const shared = (): ReportState => installState<ReportState>('reachReports', () => ({
  away: new Map(),
  slow: new Map(),
  reported: new Map(),
}));

/** Whether no route reached `link`'s machine the last time one was tried. */
export function isAway(link: FleetLinkRecord): boolean {
  const known = shared().away.get(link.machineId);
  return known !== undefined && known.pairedAt === link.pairedAt ? known.active : Boolean(link.unreachableSince);
}

function slowState(link: FleetLinkRecord): SlowState {
  const { slow } = shared();
  const known = slow.get(link.machineId);
  if (known?.pairedAt === link.pairedAt) return known;
  const now = performance.now();
  const saved: SlowState = { active: Boolean(link.slowSince), pairedAt: link.pairedAt, kinds: new Map(link.slowKinds?.map(kind => [kind, now])) };
  slow.set(link.machineId, saved);
  return saved;
}

function saveReachState(link: FleetLinkRecord, change: Pick<FleetLinkRecord, 'unreachableSince' | 'slowSince' | 'slowKinds'>): void {
  void mutateLinks(links => ({
    links: links.map(entry => entry.machineId === link.machineId && entry.pairedAt === link.pairedAt ? { ...entry, ...change } : entry),
    result: undefined,
  })).then(() => tellChangeEverywhere('fleet')).catch(error => log.warn(`Could not save whether ${link.machineId} answers`, error));
}

/**
 * Reports a problem reaching `link` on the activity list. `away`: no route reached the machine at all, so it is
 * reported once until it answers again. A timeout is kept separately and never counts the machine as away. `kind` names
 * what was asked. A single call that did not get through while the machine answers others is told to whoever made it.
 */
export function reportLinkProblem(link: FleetLinkRecord, problem: FleetProblem, away: boolean, kind = OPEN_LINE): void {
  const state = shared();
  if (problem.code === 'PEER_TIMEOUT') {
    const slow = slowState(link);
    const { active: wasSlow, kinds } = slow;
    const isNewKind = !kinds.has(kind);
    kinds.set(kind, performance.now());
    slow.active = true;
    if (!wasSlow || isNewKind) saveReachState(link, { ...(wasSlow ? {} : { slowSince: problem.at }), slowKinds: [...kinds.keys()] });
    if (wasSlow) return;
  } else if (away) {
    if (isAway(link)) return;
    state.away.set(link.machineId, { active: true, pairedAt: link.pairedAt });
    saveReachState(link, { unreachableSince: problem.at });
  } else if (problem.code === 'PEER_UNREACHABLE') {
    return;
  } else {
    const key = `${problem.code}:${problem.message}`;
    const reported = state.reported.get(link.machineId) ?? new Set<string>();
    if (reported.has(key)) return;
    reported.add(key);
    state.reported.set(link.machineId, reported);
  }
  const name = linkName(link);
  recordFleetEvent({ kind: 'problem', machineId: link.machineId, text: problem.message.startsWith(name) ? problem.message : `${name}: ${problem.message}`, problem });
}

/**
 * `link`'s machine answered a request of this `kind`: its problems may be reported again. An away machine is reported
 * back at once, a slow one when nothing is left that was too slow.
 */
export function reportLinkReached(link: FleetLinkRecord, kind = OPEN_LINE): void {
  const state = shared();
  state.reported.delete(link.machineId);
  const wasAway = isAway(link);
  const slow = slowState(link);
  if (!wasAway && !slow.active) return;
  slow.kinds.delete(kind);
  const quickSince = performance.now() - STAYED_QUICK_MS;
  for (const [other, lastSlow] of slow.kinds) if (wasAway || lastSlow <= quickSince) slow.kinds.delete(other);
  if (slow.kinds.size > 0) return;
  slow.active = false;
  state.away.set(link.machineId, { active: false, pairedAt: link.pairedAt });
  saveReachState(link, { unreachableSince: undefined, slowSince: undefined, slowKinds: undefined });
  recordFleetEvent({
    kind: 'machine.reachable',
    machineId: link.machineId,
    recoveredFrom: wasAway ? 'away' : 'slow',
    text: `${linkName(link)} ${wasAway ? 'can be reached again' : 'answers again'}.`,
  });
  void import('@/backend/services/ultrateam').then(({ wakeWaitingUltrateamMembers }) => wakeWaitingUltrateamMembers()).catch(() => undefined);
}
