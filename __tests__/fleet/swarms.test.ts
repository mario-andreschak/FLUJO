/** @jest-environment node */
import type { UltrateamView } from '@/shared/types/ultrateam';
import type { FactoryFleets } from '@/shared/types/factoryFleets';

jest.mock('@/utils/workspace', () => {
  const actual = jest.requireActual('@/utils/workspace');
  return { ...actual, listWorkspaces: async () => [{ name: 'default-workspace' }, { name: 'studio' }] };
});
type TeamRecord = { teamId: string; status: string; updatedAt: number; finishedAt?: number };
const teamsByWorkspace: Record<string, TeamRecord[]> = {};
const views = new Map<string, UltrateamView>();
jest.mock('@/backend/services/ultrateam', () => ({
  listUltrateams: async () => {
    const { getCurrentWorkspace } = jest.requireActual('@/utils/workspace');
    return teamsByWorkspace[getCurrentWorkspace()] ?? [];
  },
  hasUltrateamEnded: jest.requireActual('@/backend/services/ultrateam/teamStore').hasUltrateamEnded,
  ultrateamFleetSummary: async (record: { teamId: string }) => {
    const teamView = views.get(record.teamId);
    if (!teamView) throw new Error('board is busy');
    return jest.requireActual('@/backend/services/ultrateam/teamFleetSummary').fleetSummaryOf(teamView);
  },
}));
let fleetsConfig: unknown = null;
jest.mock('@/backend/services/factory/fleetsConfig', () => ({ resolveFleetsConfig: async () => fleetsConfig }));
const readFactoryFleets = jest.fn();
jest.mock('@/backend/services/factory/fleetsSnapshot', () => ({ readFactoryFleets: (...args: unknown[]) => readFactoryFleets(...args) }));

import { isAnyUltrateamWorking, listFleetSwarms } from '@/backend/services/fleet/swarms';
import { recentFleetEvents } from '@/backend/services/fleet/events';

const NOW = Date.parse('2026-12-20T12:00:00Z');

function view(teamId: string, change: Partial<UltrateamView> = {}): UltrateamView {
  return {
    teamId, conversationId: `chat-${teamId}`, goal: 'Write a guide\nwith details', status: 'working', createdAt: 1,
    members: [
      { name: 'boss', role: 'lead', state: 'waiting', childConversationId: 'c1', turns: 1, unread: 0, model: 'smart', effort: 'high' },
      { name: 'ana', role: 'builder', state: 'working', childConversationId: 'c2', turns: 2, unread: 0, machineId: 'laptop-2' },
      { name: 'old', role: 'builder', state: 'retired', childConversationId: 'c3', turns: 2, unread: 0 },
      { name: 'rita', role: 'reviewer', state: 'failed', childConversationId: 'c4', turns: 3, unread: 0, lastError: 'The model is down.' },
    ],
    tasks: [
      { taskId: 'goal', title: 'Write a guide', assignee: 'boss', reviewer: 'rita', status: 'running', column: 'doing' },
      { taskId: 'part-1', title: 'Part one', assignee: 'ana', reviewer: 'rita', status: 'running', column: 'doing' },
      { taskId: 'part-2', title: 'Part two', assignee: 'ana', reviewer: 'rita', status: 'ready', column: 'todo' },
      { taskId: 'part-3', title: 'Part three', assignee: 'old', reviewer: 'rita', status: 'accepted', column: 'done' },
    ],
    messages: [],
    ...change,
  };
}

describe('the swarms this machine hosts, for the Fleet map (#1889)', () => {
  beforeEach(() => {
    for (const key of Object.keys(teamsByWorkspace)) delete teamsByWorkspace[key];
    views.clear(); fleetsConfig = null; readFactoryFleets.mockReset();
  });

  it('lists the Ultrateams of every workspace with their members, machines and work, and leaves out teams that ended long ago', async () => {
    teamsByWorkspace['default-workspace'] = [
      { teamId: 'team-a', status: 'working', updatedAt: NOW - 1000 },
      { teamId: 'team-old', status: 'finished', updatedAt: NOW - 3 * 86_400_000, finishedAt: NOW - 3 * 86_400_000 },
    ];
    teamsByWorkspace.studio = [{ teamId: 'team-b', status: 'paused', updatedAt: NOW - 2000 }];
    views.set('team-a', view('team-a', { title: 'Guide team' }));
    views.set('team-b', view('team-b', { status: 'paused' }));
    views.set('team-old', view('team-old', { status: 'finished' }));
    const swarms = await listFleetSwarms({ machineId: 'desk-1', now: NOW });
    expect(swarms.map((swarm) => swarm.swarmId)).toEqual(['team-a', 'team-b']);
    expect(swarms[0]).toEqual({
      swarmId: 'team-a', kind: 'ultrateam', machineId: 'desk-1', title: 'Guide team', status: 'working', conversationId: 'chat-team-a',
      updatedAt: new Date(NOW - 1000).toISOString(), tasks: { open: 1, working: 2, review: 0, done: 1 },
      members: [
        { name: 'boss', role: 'lead', state: 'waiting', model: 'smart', effort: 'high', machineId: 'desk-1', currentTask: 'Write a guide' },
        { name: 'ana', role: 'builder', state: 'working', machineId: 'laptop-2', currentTask: 'Part one' },
        { name: 'rita', role: 'reviewer', state: 'failed', machineId: 'desk-1', lastError: 'The model is down.' },
      ],
    });
    expect(swarms[1]).toMatchObject({ title: 'Write a guide', workspace: 'studio', status: 'paused', members: expect.arrayContaining([expect.objectContaining({ name: 'ana', state: 'paused' })]) });
    expect(swarms[0].workspace).toBeUndefined();
  });

  it('knows from the team records alone whether a team works in any workspace', async () => {
    teamsByWorkspace['default-workspace'] = [{ teamId: 'team-a', status: 'finished', updatedAt: NOW }];
    teamsByWorkspace.studio = [{ teamId: 'team-b', status: 'paused', updatedAt: NOW }];
    fleetsConfig = { url: new URL('https://fleets.example') };
    expect(await isAnyUltrateamWorking()).toBe(false);
    teamsByWorkspace.studio.push({ teamId: 'team-c', status: 'working', updatedAt: NOW });
    expect(await isAnyUltrateamWorking()).toBe(true);
    expect(readFactoryFleets).not.toHaveBeenCalled();
  });

  it('adds the FACTORY fleets when a fleet server is set up, and names a fleet server it cannot read without hiding the teams', async () => {
    teamsByWorkspace['default-workspace'] = [{ teamId: 'team-a', status: 'working', updatedAt: NOW }, { teamId: 'team-busy', status: 'working', updatedAt: NOW }];
    views.set('team-a', view('team-a'));
    fleetsConfig = { url: new URL('https://fleets.example') };
    const fleets = {
      observedAt: '2026-12-20T11:59:00Z', control: false, by: null,
      fleets: [{
        fleetId: 'issues', state: 'working', fleet: { model: 'gpt-5', reasoningEffort: 'medium', goal: 'Fix issues', app: null, machines: 2, agentsPerMachine: 3 },
        members: [{ name: 'w1', machine: 'm1', role: 'builder', state: 'broken', task: 'issue-7', note: null, problem: 'Stuck' }, { name: 'w2', machine: 'm2', role: 'reviewer', state: 'asleep', task: null, note: null }],
        board: { counts: { todo: 4, doing: 2, review: 1, done: 9 }, total: 16, tasks: [] }, observedAt: '2026-12-20T11:59:00Z',
      }],
    } as unknown as FactoryFleets;
    readFactoryFleets.mockResolvedValueOnce(fleets);
    const swarms = await listFleetSwarms({ machineId: 'desk-1', now: NOW });
    expect(swarms.map((swarm) => swarm.swarmId)).toEqual(['team-a', 'issues']);
    expect(swarms[1]).toEqual({
      swarmId: 'issues', kind: 'factory-fleet', machineId: 'desk-1', title: 'Fix issues', status: 'working', updatedAt: '2026-12-20T11:59:00Z',
      tasks: { open: 4, working: 2, review: 1, done: 9 },
      members: [
        { name: 'w1', role: 'builder', state: 'failed', model: 'gpt-5', effort: 'medium', currentTask: 'issue-7', lastError: 'Stuck' },
        { name: 'w2', role: 'reviewer', state: 'idle', model: 'gpt-5', effort: 'medium' },
      ],
    });
    readFactoryFleets.mockRejectedValue(new Error('FACTORY_SOURCE_UNAVAILABLE'));
    const without = await listFleetSwarms({ machineId: 'desk-1', now: NOW + 1 });
    expect(without.map((swarm) => swarm.swarmId)).toEqual(['team-a']);
    expect(recentFleetEvents(5).at(-1)).toMatchObject({ kind: 'problem', problem: { code: 'PEER_UNREACHABLE', detail: 'FACTORY_SOURCE_UNAVAILABLE' } });
    const events = recentFleetEvents(50).length;
    await listFleetSwarms({ machineId: 'desk-1', now: NOW + 2 });
    expect(recentFleetEvents(50)).toHaveLength(events);
  });
});
