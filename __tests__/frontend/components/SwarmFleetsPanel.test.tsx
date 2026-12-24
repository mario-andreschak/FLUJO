import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

test('shows every task, message and line of a large fleet, a part at a time and each text whole', async () => {
  const large = fleet('velita-a', 'working', 'started');
  large.board.tasks = Array.from({ length: 30 }, (_, index) => ({ ...large.board.tasks[0], taskId: `velita-${index}`, title: `Task ${index} ${'t'.repeat(200)}` }));
  large.board.counts = { todo: 0, doing: 30, review: 0, done: 0 };
  large.messages = Array.from({ length: 30 }, (_, index) => ({ ...large.messages[0], messageId: `msg-${index}`, text: `Message ${index} ${'m'.repeat(600)}` }));
  large.feed = Array.from({ length: 30 }, (_, index) => ({ ...large.feed[0], text: `Line ${index}.` }));
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ observedAt: 'now', fleets: [large] }) })) as unknown as typeof fetch;
  render(<SwarmFleetsPanel />);
  const card = await screen.findByRole('region', { name: 'Swarm fleet: velita-a' });
  expect(within(card).queryByText(/^Message 0 /)).not.toBeInTheDocument();
  for (let more = within(card).queryAllByRole('button', { name: /^Show more/ }); more.length; more = within(card).queryAllByRole('button', { name: /^Show more/ })) fireEvent.click(more[0]);
  expect(within(card).getByText(`Task 29 ${'t'.repeat(200)}`)).toBeInTheDocument();
  expect(within(card).getByText(`Message 0 ${'m'.repeat(600)}`)).toBeInTheDocument();
  expect(within(card).getByText(/Line 0\./)).toBeInTheDocument();
});

test('says when the fleets cannot be read, and offers to connect when none are set up', async () => {
  global.fetch = jest.fn(async () => ({ ok: false, json: async () => ({ error: 'FACTORY_UNAVAILABLE' }) })) as unknown as typeof fetch;
  const { unmount } = render(<SwarmFleetsPanel />);
  expect(await screen.findByText('The swarm fleets cannot be read right now.')).toBeInTheDocument();
  unmount();
  global.fetch = jest.fn(async () => ({ ok: false, json: async () => ({ error: 'FACTORY_NOT_CONFIGURED' }) })) as unknown as typeof fetch;
  render(<SwarmFleetsPanel />);
  expect(await screen.findByRole('button', { name: 'Connect swarm fleets' })).toBeInTheDocument();
  expect(screen.queryByText('Swarm fleets')).not.toBeInTheDocument();
});

/** A fleet the owner can change: FACTORY's control door says what is possible now. */
const controlled = (paused: boolean) => ({
  ...fleet('velita-a', paused ? 'paused' : 'working', paused ? 'stopped' : 'started'),
  paused: paused ? { since: '2026-12-14T13:12:00.000Z', why: 'GPU credit below 20%', by: 'money guard', stopped: true, resuming: false } : null,
  machines: [{ name: 'm0', state: 'started' }, { name: 'm1', state: 'stopped', failing: true }],
  board: { counts: { todo: 0, doing: 1, review: 0, done: 0 }, total: 1, tasks: [
    { taskId: 'velita-412', title: 'Fix the captions', assignee: 'm0-a1', reviewer: null, status: 'running', column: 'doing', issue: 412, piece: 'working' }] },
  repo: 'flujo-app/velita',
  modelPolicy: { name: 'policy/velita-swarm', modelId: 'p1', members: ['Qwen4 RunPod pool', 'GLM'] },
  controls: {
    pause: paused ? { available: false, why: 'Already paused' } : { available: true },
    resume: paused ? { available: true } : { available: false, why: 'The fleet is not paused.' },
    resize: { available: true, machines: 1 }, clear: { available: true, failing: ['m1'] },
    rollout: { available: true, efforts: ['high', 'xhigh'], reasoningEffort: 'xhigh' }, 'set-goal': { available: true },
    'set-priority': { available: true, issues: [7] }, 'pause-intake': { available: true }, 'resume-intake': { available: false },
    'cancel-task': { available: true, taskIds: ['velita-412'] }, 'retry-task': { available: true, taskIds: ['velita-412'] },
    addWork: { label: 'swarm', how: 'Label it' },
  },
});

test('the owner pauses a fleet with a reason from its card; the change shows pending, then done', async () => {
  let paused = false;
  const posts: Array<{ body: Record<string, unknown>; headers: Record<string, string> }> = [];
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/factory-observatory?fleets') return { ok: true, json: async () => ({ observedAt: 'now', control: true, by: 'Mario', fleets: [controlled(paused)] }) };
    if (init?.method === 'POST') {
      posts.push({ body: JSON.parse(String(init.body)), headers: init.headers as Record<string, string> });
      return { ok: true, status: 202, json: async () => ({ request: { id: 'req-1', kind: 'pause', status: 'waiting', text: 'Filed.' } }) };
    }
    paused = true;
    return { ok: true, json: async () => ({ request: { id: 'req-1', kind: 'pause', status: 'done', text: 'Paused: every machine is stopped.' } }) };
  }) as unknown as typeof fetch;
  render(<SwarmFleetsPanel />);
  const card = await screen.findByRole('region', { name: 'Swarm fleet: velita-a' });
  expect(within(card).getByTestId('fleet-model-policy')).toHaveTextContent('From the list policy/velita-swarm: Qwen4 RunPod pool, GLM');
  expect(within(card).getByRole('link', { name: 'Edit the list' })).toHaveAttribute('href', '/models?edit=p1');
  expect(within(card).getByRole('link', { name: 'Open #412' })).toHaveAttribute('href', 'https://github.com/flujo-app/velita/issues/412');
  expect(within(card).getByRole('button', { name: 'Start m1 again' })).toBeInTheDocument();
  expect(within(card).getByRole('button', { name: 'Retry with a fresh team' })).toBeInTheDocument();
  expect(within(card).getByText(/give it the label swarm/)).toBeInTheDocument();

  fireEvent.click(within(card).getByTestId('fleet-pause'));
  fireEvent.change(within(card).getByLabelText('Why pause? (shown while paused)'), { target: { value: 'Checking the bill' } });
  fireEvent.click(within(card).getByTestId('fleet-pause-confirm'));
  expect(await within(card).findByText(/Pause: filed, the operator takes it/)).toBeInTheDocument();
  expect(posts).toHaveLength(1);
  expect(posts[0].body).toMatchObject({ fleet: 'velita-a', kind: 'pause', why: 'Checking the bill' });
  expect(posts[0].body.by).toBeUndefined();
  expect(posts[0].headers).toMatchObject({ 'Content-Type': 'application/json', 'X-Flujo-Owner-Action': '1' });

  // The card asks for the request's progress every 5 seconds until the operator is done.
  expect(await within(card).findByText(/Pause: done · Paused: every machine is stopped\./, undefined, { timeout: 8_000 })).toBeInTheDocument();
  expect(await within(card).findByText('Paused by money guard since', { exact: false })).toBeInTheDocument();
  expect(within(card).getByTestId('fleet-resume')).toBeEnabled();
}, 15_000);

test('without the control token the card stays read only', async () => {
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ observedAt: 'now', control: false, by: null, fleets: [{ ...controlled(false), controls: undefined }] }) })) as unknown as typeof fetch;
  render(<SwarmFleetsPanel />);
  const card = await screen.findByRole('region', { name: 'Swarm fleet: velita-a' });
  expect(screen.getByText('Read only: this FLUJO has no control token for these fleets.')).toBeInTheDocument();
  expect(within(card).queryByRole('button', { name: 'Pause' })).not.toBeInTheDocument();
  expect(within(card).queryByRole('button', { name: 'Retry with a fresh team' })).not.toBeInTheDocument();
});

test('shows a clear local-only message when /api/factory-observatory?fleets answers 403', async () => {
  global.fetch = jest.fn(async () => ({ ok: false, status: 403, json: async () => ({ error: 'Forbidden' }) })) as unknown as typeof fetch;
  render(<SwarmFleetsPanel />);
  expect(await screen.findByText('Swarm fleets are only available on the computer running FLUJO or through the owner’s sign-in gate.')).toBeInTheDocument();
  expect(screen.queryByText('The swarm fleets cannot be reached right now.')).not.toBeInTheDocument();
});
