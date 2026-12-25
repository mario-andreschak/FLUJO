import omit from 'lodash/omit';
import { v4 as uuid } from 'uuid';
import { connectionOf } from '@/frontend/components/models/page/modelFacts';
import { MIN_MEETING_PARTICIPANTS, type MeetingPlan } from '@/shared/types/meeting';
import type { Model } from '@/shared/types/model';
import { freeName } from '@/shared/utils/freeName';
import { answererOfAi, isFirstThisThenThat, isMeeting, isSomebody, type Answerer } from '../answerers';
import type { AgentChoice, SetupServices } from '../services';

/** One who takes part in a meeting. The same AI can take part twice. */
export type Member = MeetingPlan['participants'][number];

export const EMPTY_PLAN: MeetingPlan = { participants: [] };

export const isEnough = ({ participants }: MeetingPlan): boolean => participants.length >= MIN_MEETING_PARTICIPANTS;

/** The id of the AI or the agent. Those of other machines have none here. */
export const whoIs = ({ modelId, flowId, personaId }: Member): string | undefined => modelId ?? flowId ?? personaId;

export const memberOf = ({ kind, id, name }: Answerer): Member => ({
  id: uuid(),
  name,
  ...(kind === 'memory' ? { personaId: id } : kind === 'agent' ? { flowId: id } : { modelId: id }),
});

/** Nobody has the name of somebody else, and nobody leads who is not there any more. */
export function withMembers(plan: MeetingPlan, members: readonly Member[]): MeetingPlan {
  const participants = members.reduce<Member[]>(
    (named, member) => [...named, { ...member, name: freeName(member.name, named) }], [],
  );
  if (participants.some(({ id }) => id === plan.moderatorParticipantId)) return { ...plan, participants };
  return { ...omit(plan, 'moderatorParticipantId'), participants, policy: omit(plan.policy, 'moderatorMode') };
}

export interface Known {
  ais: Model[];
  agents: AgentChoice[];
  agentsWithMemory: AgentChoice[];
}

export async function everybody({ ais, agents, agentsWithMemory }: SetupServices): Promise<Known> {
  const [models, plain, withMemory] = await Promise.all([ais(), agents(), agentsWithMemory()]);
  return { ais: models, agents: plain, agentsWithMemory: withMemory };
}

/** The one of a plan as they are now: nothing when they are gone. A link knows only the id of whom it brings. */
function known({ ais, agents, agentsWithMemory }: Known, member: Member): Member | undefined {
  const { modelId, flowId, personaId, name } = member;
  if (modelId) return ais.some(({ id }) => id === modelId) ? member : undefined;
  if (!flowId && !personaId) return member;
  const agent = (flowId ? agents : agentsWithMemory).find(({ id }) => id === (flowId ?? personaId));
  return agent && { ...member, name: name || agent.name };
}

const connectionKey = (model: Model) => JSON.stringify(connectionOf(model));

/** Who could take part beside those that do, the most different ones first: they see a thing with other eyes. */
function others({ ais, agents, agentsWithMemory }: Known, taken: readonly Member[], first: Answerer): Answerer[] {
  const isFree = ({ id }: { id: string }) => !taken.some(member => whoIs(member) === id);
  const isTaken = ({ id }: Model) => !isFree({ id });
  const plain = ais.filter(model => !isFirstThisThenThat(model));
  const used = new Set(plain.filter(isTaken).map(connectionKey));
  const free = plain.filter(isFree);
  return [
    ...(isFree(first) ? [first] : []),
    ...free.filter(model => !used.has(connectionKey(model))).map(answererOfAi),
    ...free.map(answererOfAi),
    ...agentsWithMemory.filter(isFree).map(({ id, name }): Answerer => ({ kind: 'memory', id, name })),
    ...agents.filter(isFree).map(({ id, name }): Answerer => ({ kind: 'agent', id, name })),
    first,
  ].filter(answerer => isSomebody(answerer) && !isMeeting(answerer));
}

/** A meeting that can begin: with those of the plan who are still there, and somebody more until they are enough. */
export function readyPlan(plan: MeetingPlan, installed: Known, first: Answerer): MeetingPlan {
  const members = plan.participants.flatMap(member => known(installed, member) ?? []);
  while (members.length < MIN_MEETING_PARTICIPANTS) {
    const [next] = others(installed, members, first);
    if (!next) break;
    members.push(memberOf(next));
  }
  return withMembers(plan, members);
}
