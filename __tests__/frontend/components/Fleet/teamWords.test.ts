import { teamState } from '@/frontend/components/Fleet/page/teamWords';
import type { FleetSwarmSummary } from '@/shared/types/fleet';
import { t } from '../../../fixtures/fleet/fleetPage';

const team = (status: string, asOf?: string) => ({ swarmId: 'team-1', kind: 'ultrateam', machineId: 'm_studio', title: 'Docs', status, members: [], tasks: { open: 0, working: 1, review: 0, done: 0 }, asOf }) as FleetSwarmSummary;

it('does not say of a team that it works while its machine does not answer', () => {
  expect(teamState(team('working'), { t })).toMatchObject({ state: 'working', text: t('fleet.swarm.state.working') });
  expect(teamState(team('working', '2026-12-26T07:46:00Z'), { t })).toEqual({ text: t('machines.state.away'), isPaused: false, isOver: false });
  expect(teamState(team('finished', '2026-12-26T07:46:00Z'), { t })).toMatchObject({ text: t('fleet.swarm.state.finished'), isOver: true });
});
