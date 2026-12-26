import type { TalkPart } from './types';

export const isOtherDay = (one: number, other: number): boolean => new Date(one).toDateString() !== new Date(other).toDateString();

function timesOf(part: TalkPart): [from?: number, to?: number] {
  if (part.kind === 'slot') return [];
  if (part.kind === 'steps') return [part.steps[0]?.startedAt, part.steps.at(-1)?.startedAt];
  return [part.message.timestamp, part.message.timestamp];
}

/** The parts with which another day begins than the one before them, and when. */
export function daysWithin(parts: readonly TalkPart[], startedAt: number): ReadonlyMap<string, number> {
  const days = new Map<string, number>();
  let before = startedAt;
  for (const part of parts) {
    const [from, to] = timesOf(part);
    if (from === undefined || to === undefined) continue;
    if (isOtherDay(before, from)) days.set(part.id, from);
    before = to;
  }
  return days;
}
