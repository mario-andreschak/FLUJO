import { render, screen, waitFor, within } from '@testing-library/react';
import SwarmFleetsPanel from '@/frontend/components/Waves/SwarmFleetsPanel';

const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; });

const fleet = (fleetId: string, state: string, machineState: string) => ({
  fleetId, observedAt: '2026-12-14T07:30:00.000Z', state,
  fleet: { app: 'gs-velita-swarm', machines: 1, agentsPerMachine: 3, model: 'qwen4-35b', reasoningEffort: 'xhigh', goal: 'Fix the Velita issues' },
  operator: { reporting: true, lastRoundAt: '2026-12-14T07:29:30.000Z', problems: [] },
  intake: { queue: 2, active: 1, byStatus: {} }, boardSeenAt: '2026-12-14T06:18:07.992Z',
  machines: [{ name: 'm0', state: machineState }],
  members: [
    { name: 'm0-a0', machine: 'm0', role: 'lead', state: machineState === 'started' ? 'working' : 'asleep', task: null, note: 'Leading' },
    { name: 'm0-a1', machine: 'm0', role: 'builder', state: machineState === 'started' ? 'waiting' : 'asleep', task: 'velita-1', note: null },
  ],
  working: machineState === 'started' ? 1 : 0,
  board: { counts: { todo: 0, doing: 1, review: 0, done: 552 }, total: 553, tasks: [
    { taskId: 'velita-1', title: 'Fix the captions', assignee: 'm0-a1', reviewer: 'm0-a2', status: 'running', column: 'doing', checklist: '2 of 5 done', round: 2 },
    { taskId: 'velita-0', title: 'Older work', assignee: 'm0-a1', reviewer: 'm0-a2', status: 'accepted', column: 'done' },
  ] },
  messages: [{ messageId: 'msg-1', from: 'm0-a1', to: 'm0-a0', text: 'velita-1: tests pass, handing in', at: '2026-12-14T07:20:00.000Z' }],
  feed: [{ at: '2026-12-14T07:00:00.000Z', text: 'Started m0 again.' }],
});

test('shows each fleet like a team card: members by machine, four columns, messages and the operator feed', async () => {
  const fetcher = jest.fn(async () => ({ ok: true, json: async () => ({ observedAt: 'now', fleets: [fleet('velita-a', 'working', 'started'), fleet('velita-b', 'resting', 'stopped')] }) }));
  global.fetch = fetcher as unknown as typeof fetch;
  render(<SwarmFleetsPanel />);
  const a = await screen.findByRole('region', { name: 'Swarm fleet: velita-a' });
  expect(within(a).getByText('Working')).toBeInTheDocument();
  expect(within(a).getByText('1 machines · 2 agents · 1 working · qwen4-35b')).toBeInTheDocument();
  expect(within(a).getByText('m0 on')).toBeInTheDocument();
  expect(within(a).getByText('m0-a0 · lead · working')).toBeInTheDocument();
  expect(within(a).getByText('m0-a1 · builder · waiting (no AI in use) · velita-1')).toBeInTheDocument();
  const doing = within(a).getByRole('list', { name: 'Doing' });
  expect(within(doing).getByText('Fix the captions')).toBeInTheDocument();
  expect(within(doing).getByText('velita-1 · by m0-a1 · 2 of 5 done · round 2')).toBeInTheDocument();
  expect(within(a).getByText('Accepted (552)')).toBeInTheDocument();
  expect(within(a).getByText('and 551 more')).toBeInTheDocument();
  expect(within(a).getByText('velita-1: tests pass, handing in')).toBeInTheDocument();
  expect(within(a).getByText(/Started m0 again\./)).toBeInTheDocument();
  const b = screen.getByRole('region', { name: 'Swarm fleet: velita-b' });
  expect(within(b).getByText('Resting: machines off until new work comes in')).toBeInTheDocument();
  expect(within(b).getByText('m0 off')).toBeInTheDocument();
  expect(within(b).getByText('m0-a0 · lead · asleep (machine off)')).toBeInTheDocument();
  expect(within(b).getByText(/Board as last seen/)).toBeInTheDocument();
  expect(fetcher).toHaveBeenCalledWith('/api/factory-observatory?fleets', { cache: 'no-store' });
});

test('says when the fleets cannot be read, and shows nothing when none are set up', async () => {
  global.fetch = jest.fn(async () => ({ ok: false, json: async () => ({ error: 'FACTORY_UNAVAILABLE' }) })) as unknown as typeof fetch;
  const { unmount } = render(<SwarmFleetsPanel />);
  expect(await screen.findByText('The swarm fleets cannot be read right now.')).toBeInTheDocument();
  unmount();
  global.fetch = jest.fn(async () => ({ ok: false, json: async () => ({ error: 'FACTORY_NOT_CONFIGURED' }) })) as unknown as typeof fetch;
  const { container } = render(<SwarmFleetsPanel />);
  await waitFor(() => expect(container).toBeEmptyDOMElement());
});
