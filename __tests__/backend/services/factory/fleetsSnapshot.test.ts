import { readFactoryFleets } from '@/backend/services/factory/fleetsSnapshot';
import type { FactoryFleetsConfig } from '@/backend/services/factory/fleetsConfig';

jest.mock('@/utils/storage/backend', () => ({ loadItem: jest.fn(), saveItem: jest.fn() }));
jest.mock('@/utils/encryption', () => ({ encryptApiKey: jest.fn(), decryptApiKey: jest.fn() }));

const TOKEN = 'fleetview0123456789abcdefABCDEF_-fleetview';
const CONTROL = 'fleetcontrol0123456789abcdefABCDEF_-control';
const config: FactoryFleetsConfig = { source: 'environment', url: new URL('http://127.0.0.1:4344/v1/fleets'), viewerToken: TOKEN, controlToken: null, by: 'Mario', fleets: {} };

/** What FACTORY's fleet view server (`factory operator present`) answers for one working and one resting fleet. */
function answer() {
  const fleet = (fleetId: string, state: string) => ({
    schemaVersion: 1, fleetId, observedAt: '2026-12-14T07:30:00.000Z', state,
    fleet: { app: 'gs-velita-swarm', runId: 'velita-swarm-3', machines: 2, agentsPerMachine: 3, model: 'qwen4', reasoningEffort: 'xhigh', goal: 'Fix the Velita issues' },
    operator: { reporting: true, lastRoundAt: '2026-12-14T07:29:30.000Z', intervalMs: 60000, problems: [], job: null },
    intake: { queue: 2, active: 1, paused: false, byStatus: { merged: 4 } },
    boardSeenAt: '2026-12-14T07:29:00.000Z',
    machines: [{ name: 'm0', state: 'started', bundle: 'current', agents: 3, restarts: 0 }, { name: 'm1', state: 'stopped', bundle: 'current', agents: 3, restarts: 1, failing: true }],
    members: [
      { name: 'm0-a0', machine: 'm0', role: 'lead', state: 'working', task: null, note: 'Leading', updatedAt: null },
      { name: 'm0-a1', machine: 'm0', role: 'builder', state: 'waiting', task: 'velita-1', note: null, updatedAt: null, secret: 'not passed on' },
      { name: 'm1-a0', machine: 'm1', role: 'superuser', state: 'dancing', task: null, note: null, updatedAt: null },
    ],
    working: 99,
    board: { counts: { todo: 1, doing: 1, review: 0, done: 552 }, total: 554, tasks: [
      { taskId: 'velita-1', title: 'Fix velita-1', assignee: 'm0-a1', reviewer: 'm0-a2', status: 'running', column: 'doing', checklist: '2 of 5 done', round: 2 },
      { taskId: 'velita-2', title: 'x'.repeat(5000), assignee: 'm0-a1', reviewer: null, status: 'paused', column: 'sideways' },
    ] },
    messages: [{ messageId: 'msg-1', from: 'm0-a1', to: 'm0-a0', text: 'handing in velita-1', at: '2026-12-14T07:20:00.000Z' }],
    feed: [{ at: '2026-12-14T07:00:00.000Z', type: 'machine.restarted', text: 'Started m1 again.' }],
  });
  return { schemaVersion: 1, observedAt: '2026-12-14T07:30:00.000Z', scope: 'cloud-lite-fleets', capabilities: { fleets: true, commands: false },
    fleets: [fleet('velita-a', 'working'), fleet('velita-b', 'resting'), { schemaVersion: 1, fleetId: 'gone', state: 'unavailable', error: 'FLEET_UNAVAILABLE' }] };
}

test('reads the fleets from the local fleet view server with the bearer and passes on a checked copy', async () => {
  const fetcher = jest.fn(async (url: string, init?: RequestInit) => {
    expect(url).toBe('http://127.0.0.1:4344/v1/fleets');
    expect(init?.headers).toMatchObject({ Authorization: `Bearer ${TOKEN}` });
    expect(init?.redirect).toBe('error');
    return Response.json(answer());
  }) as unknown as typeof fetch;
  const result = await readFactoryFleets(config, fetcher);
  expect(result.fleets.map((fleet) => [fleet.fleetId, fleet.state])).toEqual([['velita-a', 'working'], ['velita-b', 'resting'], ['gone', 'unavailable']]);
  const [a] = result.fleets;
  expect(a.members.map((member) => [member.name, member.role, member.state, member.task])).toEqual([
    ['m0-a0', 'lead', 'working', null], ['m0-a1', 'builder', 'waiting', 'velita-1'], ['m1-a0', 'builder', 'waiting', null]]);
  expect(a.working).toBe(1);
  expect(a.board.counts).toEqual({ todo: 1, doing: 1, review: 0, done: 552 });
  expect(a.board.tasks[0]).toEqual({ taskId: 'velita-1', title: 'Fix velita-1', assignee: 'm0-a1', reviewer: 'm0-a2', status: 'running', column: 'doing', checklist: '2 of 5 done', round: 2 });
  expect(a.board.tasks[1].title).toHaveLength(5000);
  expect(a.board.tasks[1].column).toBe('todo');
  expect(a.machines[1]).toEqual({ name: 'm1', state: 'stopped', failing: true });
  expect(a.messages[0].text).toBe('handing in velita-1');
  expect(a.feed).toEqual([{ at: '2026-12-14T07:00:00.000Z', text: 'Started m1 again.' }]);
  expect(JSON.stringify(result)).not.toContain(TOKEN);
  expect(JSON.stringify(result)).not.toContain('not passed on');
  expect(result.fleets[2].members).toEqual([]);
});

test('sends the token only to a fleet view server address', async () => {
  const fetcher = jest.fn() as unknown as typeof fetch;
  await expect(readFactoryFleets(null, fetcher)).rejects.toThrow('FACTORY_NOT_CONFIGURED');
  for (const url of ['http://example.com:4344/v1/fleets', 'http://127.0.0.1/v1/fleets', 'ftp://127.0.0.1:4344/v1/fleets',
    'http://127.0.0.1:4344/v1/snapshot', 'http://user:pw@127.0.0.1:4344/v1/fleets', 'http://127.0.0.1:4344/v1/fleets?x=1']) {
    await expect(readFactoryFleets({ ...config, url: new URL(url) }, fetcher)).rejects.toThrow('FACTORY_CONFIG_INVALID');
  }
  expect(fetcher).not.toHaveBeenCalled();
});

test('with a control token and the server\'s control door, passes on the controls, the pause and who changed what', async () => {
  const body = answer();
  body.capabilities = { fleets: true, commands: true, requests: ['pause'] } as typeof body.capabilities;
  Object.assign(body.fleets[0], {
    state: 'paused', paused: { since: '2026-12-14T13:12:00.000Z', why: 'GPU credit below 20%', by: 'money guard', stopped: true, resuming: false },
    controls: { pause: { available: false, why: 'Already paused' }, resume: { available: true }, resize: { available: true, machines: 2, min: 1 },
      clear: { available: true, machines: ['m1'] }, rollout: { available: true, efforts: ['high', 'xhigh'], reasoningEffort: 'xhigh', endpoint: true },
      'set-priority': { available: true, issues: [412, 7, -1] }, 'cancel-task': { available: true, taskIds: ['velita-1'] },
      addWork: { label: 'swarm', how: 'Label a GitHub issue' }, 'make-coffee': { available: true } },
    feed: [{ at: '2026-12-14T13:12:00.000Z', type: 'operator.paused', text: 'Paused.', by: 'money guard' }],
  });
  const tasks = (body.fleets[0] as unknown as { board: { tasks: Array<Record<string, unknown>> } }).board.tasks;
  Object.assign(tasks[0], { issue: 412, piece: 'working' });
  const fetcher = jest.fn(async () => Response.json(body)) as unknown as typeof fetch;
  const read = await readFactoryFleets({ ...config, controlToken: CONTROL }, fetcher);
  expect(read.control).toBe(true);
  expect(read.by).toBe('Mario');
  const [a] = read.fleets;
  expect(a.state).toBe('paused');
  expect(a.paused).toEqual({ since: '2026-12-14T13:12:00.000Z', why: 'GPU credit below 20%', by: 'money guard', stopped: true, resuming: false });
  expect(a.controls).toEqual({ pause: { available: false, why: 'Already paused' }, resume: { available: true }, resize: { available: true, machines: 2 },
    clear: { available: true, failing: ['m1'] }, rollout: { available: true, efforts: ['high', 'xhigh'], reasoningEffort: 'xhigh' },
    'set-priority': { available: true, issues: [412, 7] }, 'cancel-task': { available: true, taskIds: ['velita-1'] },
    addWork: { label: 'swarm', how: 'Label a GitHub issue' } });
  expect(a.board.tasks[0]).toMatchObject({ issue: 412, piece: 'working' });
  expect(a.feed).toEqual([{ at: '2026-12-14T13:12:00.000Z', text: 'Paused.', by: 'money guard' }]);
  expect(JSON.stringify(read)).not.toContain(CONTROL);
  // The viewer token reads; the control token is never sent for reading.
  expect((fetcher as unknown as jest.Mock).mock.calls[0][1].headers).toMatchObject({ Authorization: `Bearer ${TOKEN}` });
  // Without a control token in FLUJO the view stays read only, whatever the server offers.
  const readOnly = await readFactoryFleets(config, jest.fn(async () => Response.json(body)) as unknown as typeof fetch);
  expect(readOnly.control).toBe(false);
  expect(readOnly.fleets[0].controls).toBeUndefined();
});

test('passes on every fleet, member, task and message of a large installation, whole', async () => {
  const body = answer();
  const [fleet] = body.fleets as Array<ReturnType<typeof answer>['fleets'][number] & Record<string, any>>;
  const times = <T,>(count: number, make: (index: number) => T) => Array.from({ length: count }, (_, index) => make(index));
  fleet.fleet!.goal = 'g'.repeat(50_000);
  fleet.members = times(3_000, index => ({ ...fleet.members[0], name: `m0-a${index}` }));
  fleet.board.tasks = times(3_000, index => ({ ...fleet.board.tasks[0], taskId: `velita-${index}` }));
  fleet.messages = times(3_000, index => ({ ...fleet.messages[0], messageId: `msg-${index}`, text: `${index} ${'x'.repeat(3_000)}` }));
  fleet.operator.problems = times(40, index => `Problem ${index}`);
  body.fleets = [...times(100, index => ({ schemaVersion: 1, fleetId: `small-${index}`, state: 'resting' })), fleet] as typeof body.fleets;

  const read = await readFactoryFleets(config, jest.fn(async () => Response.json(body)) as unknown as typeof fetch);
  expect(read.fleets).toHaveLength(101);
  const large = read.fleets[100];
  expect([large.members, large.board.tasks, large.messages, large.operator.problems].map(({ length }) => length)).toEqual([3_000, 3_000, 3_000, 40]);
  expect(large.fleet.goal).toHaveLength(50_000);
  expect(large.messages[2_999].text).toBe(`2999 ${'x'.repeat(3_000)}`);
});

test('goes on reading while something arrives, and stops when the server falls silent', async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  try {
    const answering = (silent: boolean) => jest.fn(async (_url: string, init?: RequestInit) => new Response(new ReadableStream({
      start(controller) {
        const parts = JSON.stringify(answer()).match(/[^]{1,3000}/g)!;
        const sending = setInterval(() => {
          controller.enqueue(new TextEncoder().encode(parts.shift()));
          if (parts.length) return;
          clearInterval(sending);
          controller.close();
        }, silent ? 9_000 : 5_000);
        init!.signal!.addEventListener('abort', () => {
          clearInterval(sending);
          controller.error(new Error('aborted'));
        });
      },
    }))) as unknown as typeof fetch;
    const slow = readFactoryFleets(config, answering(false));
    await jest.advanceTimersByTimeAsync(60_000);
    expect((await slow).fleets).toHaveLength(3);
    const silent = expect(readFactoryFleets(config, answering(true))).rejects.toThrow('FACTORY_SOURCE_UNAVAILABLE');
    await jest.advanceTimersByTimeAsync(60_000);
    await silent;
  } finally { jest.useRealTimers(); }
});

test('refuses an answer that is not a fleet view', async () => {
  const reply = (body: unknown, status = 200) => jest.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  await expect(readFactoryFleets(config, reply({}, 401))).rejects.toThrow('FACTORY_SOURCE_UNAVAILABLE');
  await expect(readFactoryFleets(config, reply({ ...answer(), capabilities: { fleets: true } }))).rejects.toThrow('FACTORY_SOURCE_INVALID');
  await expect(readFactoryFleets(config, reply({ ...answer(), scope: 'local-coordinator' }))).rejects.toThrow('FACTORY_SOURCE_INVALID');
  await expect(readFactoryFleets(config, reply({ ...answer(), fleets: [{ fleetId: '../x' }] }))).rejects.toThrow('FACTORY_SOURCE_INVALID');
  await expect(readFactoryFleets(config, jest.fn(async () => new Response('not json')) as unknown as typeof fetch)).rejects.toThrow('FACTORY_SOURCE_INVALID');
});
