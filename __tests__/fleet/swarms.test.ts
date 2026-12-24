/** @jest-environment node */
import type { UltrateamView } from '@/shared/types/ultrateam';
import type { FactoryFleets } from '@/shared/types/factoryFleets';
import type { FleetSwarmSummary } from '@/shared/types/fleet';

jest.mock('@/utils/workspace', () => {
  const actual = jest.requireActual('@/utils/workspace');
  return { ...actual, listWorkspaces: async () => [{ name: 'default-workspace' }, { name: 'studio' }] };
});
type TeamRecord = { teamId: string; status: string; updatedAt: number; finishedAt?: number; fleetSummary?: Omit<FleetSwarmSummary, 'machineId' | 'workspace' | 'updatedAt'> };
const teamsByWorkspace: Record<string, TeamRecord[]> = {};
const views = new Map<string, UltrateamView>();
const mockViewUltrateam = jest.fn(async (record: { teamId: string }) => {
  const teamView = views.get(record.teamId);
  if (!teamView) throw new Error('board is busy');
  return teamView;
});
const mockSaveUltrateamFleetSummary = jest.fn(async (teamId: string, summary: TeamRecord['fleetSummary']) => {
  const { getCurrentWorkspace } = jest.requireActual('@/utils/workspace');
  const record = (teamsByWorkspace[getCurrentWorkspace()] ?? []).find((candidate) => candidate.teamId === teamId);
  if (record) record.fleetSummary = summary;
  return record ?? null;
});
jest.mock('@/backend/services/ultrateam', () => ({
  listUltrateams: async () => {
    const { getCurrentWorkspace } = jest.requireActual('@/utils/workspace');
    return teamsByWorkspace[getCurrentWorkspace()] ?? [];
  },
  saveUltrateamFleetSummary: (...args: unknown[]) => mockSaveUltrateamFleetSummary(...(args as [string, TeamRecord['fleetSummary']])),
  viewUltrateam: (...args: unknown[]) => mockViewUltrateam(...(args as [{ teamId: string }])),
}));
let fleetsConfig: unknown = null;
jest.mock('@/backend/services/factory/fleetsConfig', () => ({ resolveFleetsConfig: async () => fleetsConfig }));
const readFactoryFleets = jest.fn();
jest.mock('@/backend/services/factory/fleetsSnapshot', () => ({ readFactoryFleets: (...args: unknown[]) => readFactoryFleets(...args) }));

import { listFleetSwarms } from '@/backend/services/fleet/swarms';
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
    views.clear(); fleetsConfig = null; readFactoryFleets.mockReset(); mockViewUltrateam.mockClear(); mockSaveUltrateamFleetSummary.mockClear();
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

  it('reads a running team without its messages or events', async () => {
    const record = { teamId: 'team-live', status: 'working', updatedAt: NOW };
    teamsByWorkspace['default-workspace'] = [record];
    views.set('team-live', view('team-live'));
    await listFleetSwarms({ machineId: 'desk-1', now: NOW });
    expect(mockViewUltrateam).toHaveBeenCalledWith(record, { detail: 'summary' });
  });

  it('lists an ended team from its saved summary without opening its board', async () => {
    teamsByWorkspace['default-workspace'] = [{
      teamId: 'team-done', status: 'finished', updatedAt: NOW - 1000, finishedAt: NOW - 1000,
      fleetSummary: {
        swarmId: 'team-done', kind: 'ultrateam', title: 'Finished team', status: 'finished', conversationId: 'chat-team-done',
        tasks: { open: 0, working: 0, review: 0, done: 2 },
        members: [{ name: 'boss', role: 'lead', state: 'done' }],
      },
    }];
    expect(await listFleetSwarms({ machineId: 'desk-1', now: NOW })).toEqual([expect.objectContaining({
      swarmId: 'team-done', machineId: 'desk-1', title: 'Finished team', status: 'finished',
    })]);
    expect(mockViewUltrateam).not.toHaveBeenCalled();
  });

  it('reads and saves the summary once for a team that ended before summaries were saved', async () => {
    teamsByWorkspace['default-workspace'] = [{ teamId: 'team-old-format', status: 'finished', updatedAt: NOW - 1000, finishedAt: NOW - 1000 }];
    views.set('team-old-format', view('team-old-format', { status: 'finished' }));
    await listFleetSwarms({ machineId: 'desk-1', now: NOW });
    views.delete('team-old-format');
    await listFleetSwarms({ machineId: 'desk-1', now: NOW + 1 });
    expect(mockViewUltrateam).toHaveBeenCalledTimes(1);
    expect(mockSaveUltrateamFleetSummary).toHaveBeenCalledWith('team-old-format', expect.objectContaining({ swarmId: 'team-old-format', status: 'finished' }));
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
