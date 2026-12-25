import type { Answerer } from '@/frontend/chat/setup/answerers';
import { EMPTY_PLAN, memberOf, readyPlan, type Known } from '@/frontend/chat/setup/meeting/plan';
import { withMembers, type Member } from '@/shared/utils/meetingPlan';
import type { Model } from '@/shared/types/model';

const model = (id: string, more: Partial<Model> = {}): Model => ({ id, name: id, displayName: `The ${id}`, ApiKey: '', ...more });
const installed = (more: Partial<Known> = {}): Known => ({
  ais: [model('claude', { provider: 'claude-subscription' }), model('claude-2', { provider: 'claude-subscription' }), model('local', { provider: 'ollama' })],
  agents: [{ id: 'mail', name: 'Mail helper' }],
  agentsWithMemory: [{ id: 'ida', name: 'Ida' }],
  ...more,
});
const claude: Answerer = { kind: 'ai', id: 'claude', name: 'The claude' };
const who = ({ participants }: { participants: Member[] }) => participants.map(({ modelId, flowId, personaId }) => modelId ?? flowId ?? personaId);

describe('who takes part without a choice of the person', () => {
  it('is the AI they use and one that is connected in another way', () => {
    expect(who(readyPlan(EMPTY_PLAN, installed(), claude))).toEqual(['claude', 'local']);
  });

  it('is an agent where there is one AI, and the same AI twice where there is nothing else', () => {
    const one = installed({ ais: [model('claude')], agentsWithMemory: [] });
    expect(who(readyPlan(EMPTY_PLAN, one, claude))).toEqual(['claude', 'mail']);
    const twice = readyPlan(EMPTY_PLAN, { ...one, agents: [] }, claude);
    expect(who(twice)).toEqual(['claude', 'claude']);
    expect(new Set(twice.participants.map(({ name }) => name)).size).toBe(2);
    expect(new Set(twice.participants.map(({ id }) => id)).size).toBe(2);
  });

  it('is nobody on a new installation', () => {
    const nothing = { ais: [], agents: [], agentsWithMemory: [] };
    expect(who(readyPlan(EMPTY_PLAN, nothing, { kind: 'ai', id: '', name: '' }))).toEqual([]);
  });
});

it('keeps those of the last meeting who are still there, also those of other machines and programs', () => {
  const plan = { participants: [
    { id: 'a', name: 'Old one', modelId: 'gone' },
    { id: 'b', name: 'Ida', personaId: 'ida' },
    { id: 'c', name: 'Planner · Studio', fleet: { machineId: 'm', target: 'flow-Planner', targetKind: 'agent' as const } },
    { id: 'd', name: 'Outside', a2a: { peerId: 'p' } },
  ] };
  expect(readyPlan(plan, installed(), claude).participants.map(({ id }) => id)).toEqual(['b', 'c', 'd']);
});

it('names somebody a link brings, of whom it knows only the id', () => {
  const plan = { participants: [memberOf({ kind: 'memory', id: 'ida', name: '' })] };
  expect(readyPlan(plan, installed(), claude).participants[0]).toMatchObject({ personaId: 'ida', name: 'Ida' });
});

it('gives a second one with the same name a name of its own, and lets nobody lead who was taken out', () => {
  const ana: Member = { id: 'a', name: 'Ana', modelId: 'claude' };
  const plan = { participants: [ana], moderatorParticipantId: 'a', policy: { maxRounds: 3, moderatorMode: 'facilitated' as const } };
  expect(withMembers(plan, [ana, { ...ana, id: 'b' }]).participants.map(({ name }) => name)).toEqual(['Ana', 'Ana (2)']);
  expect(withMembers(plan, [{ ...ana, id: 'b' }])).toEqual({ participants: [{ ...ana, id: 'b' }], policy: { maxRounds: 3 } });
});
