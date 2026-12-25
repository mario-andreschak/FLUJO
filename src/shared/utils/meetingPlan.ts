import omit from 'lodash/omit';
import type { MeetingPlan } from '@/shared/types/meeting';
import { freeName } from './freeName';

/** One who takes part in a meeting. The same AI can take part twice. */
export type Member = MeetingPlan['participants'][number];

/** Nobody has the name of somebody else, and nobody leads who is not there any more. */
export function withMembers(plan: MeetingPlan, members: readonly Member[]): MeetingPlan {
  const participants = members.reduce<Member[]>(
    (named, member) => [...named, { ...member, name: freeName(member.name, named) }], [],
  );
  if (participants.some(({ id }) => id === plan.moderatorParticipantId)) return { ...plan, participants };
  return { ...omit(plan, 'moderatorParticipantId'), participants, policy: omit(plan.policy, 'moderatorMode') };
}
