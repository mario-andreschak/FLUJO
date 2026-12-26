import type { FleetEvent } from '@/shared/types/fleet';

/** A machine did not answer, or only slowly, until `end`. */
export interface Outage { kind: 'away' | 'slow'; end: string }

const isReachProblem = ({ kind, problem }: FleetEvent) => kind === 'problem' && (problem?.code === 'PEER_UNREACHABLE' || problem?.code === 'PEER_TIMEOUT');

/** What happened, oldest first, with everything one outage of a machine left behind as one entry where it began. */
export function withOutages(events: readonly FleetEvent[]): Array<{ event: FleetEvent; outage?: Outage }> {
  const lines: Array<{ event: FleetEvent; outage?: Outage }> = [];
  const open = new Map<string, { event: FleetEvent; outage?: Outage }>();
  for (const event of events) {
    const { machineId, kind, problem, recoveredFrom } = event;
    const began = machineId && open.get(machineId);
    if (began && kind === 'machine.reachable') {
      const isSlow = recoveredFrom === 'slow' && began.event.problem?.code === 'PEER_TIMEOUT';
      began.outage = { kind: isSlow ? 'slow' : 'away', end: event.at };
      open.delete(machineId);
    } else if (began && isReachProblem(event)) {
      if (problem?.code === 'PEER_UNREACHABLE') began.event = { ...event, id: began.event.id, at: began.event.at };
    } else {
      const line = { event };
      lines.push(line);
      if (machineId && isReachProblem(event)) open.set(machineId, line);
    }
  }
  return lines;
}
