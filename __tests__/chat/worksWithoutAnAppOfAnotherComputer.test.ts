/** An app of another computer that is away: the agent works without it, says which computer it is and why, and has it again later. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { problemFrom, FleetError } from '@/backend/services/fleet/errors';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import type { FleetErrorCode, FleetLinkRecord, FleetProblem } from '@/shared/types/fleet';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(180_000);

/** The app is asked over the link to the laptop. Its address here is for everything else, for example its list of tools. */
jest.mock('@/backend/services/fleet/client', () => {
  const actual = jest.requireActual<typeof import('@/backend/services/fleet/client')>('@/backend/services/fleet/client');
  const { FleetError: Refusal } = jest.requireActual<typeof import('@/backend/services/fleet/errors')>('@/backend/services/fleet/errors');
  return {
    ...actual,
    fleetFetch: async (...[machine, path, init]: Parameters<typeof actual.fleetFetch>) => {
      if (!path.startsWith('/mcp-proxy/')) return actual.fleetFetch(machine, path, init);
      const { status, body } = mockLaptopAnswers(init?.method ?? 'GET', String(init?.body ?? ''));
      if (body && 'problem' in body) throw new Refusal(body.problem as FleetProblem);
      return new Response(body && JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    },
  };
});

const LAPTOP = `m_${'a'.repeat(26)}`;
const SINCE = '2026-11-02T08:00:00.000Z';
let flujo: RealChatServer;
let relay: Server;
/** What the relay of this FLUJO answers for the app of the laptop: a refusal, or nothing when the app works. */
let refusal: { status: number; body: object; unlessKey?: boolean } | undefined;
let app = '';
let agent = '';
let chat = '';
let tests = 0;

const refusedWith = (code: FleetErrorCode, more: { clockAheadMs?: number } = {}) => ({
  status: 409, body: { problem: { ...problemFrom(FleetError.of(code, `The laptop said ${code}.`)), ...more } },
});
const WAYS: Array<[string, typeof refusal, FleetErrorCode, object?]> = [
  ['is away', refusedWith('PEER_UNREACHABLE'), 'PEER_UNREACHABLE'],
  ['has a wrong clock', refusedWith('CLOCK_SKEW', { clockAheadMs: 3_600_000 }), 'CLOCK_SKEW', { clockAheadMs: 3_600_000 }],
  ['is locked', { status: 423, body: { error: 'encryption_locked' } }, 'LOCKED'],
  ['has a FLUJO that is too old', refusedWith('VERSION_MISMATCH'), 'VERSION_MISMATCH'],
  ['does not allow it', refusedWith('SCOPE_DENIED'), 'SCOPE_DENIED'],
];

const encodeToolName = () => flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>('backend/execution/flow/handlers/toolNamespace').encodeToolName(app, 'echo');
const heard = (text: string) => waitUntil(() => flujo.ai.isThinkingAbout(text), { waitingFor: `the AI to hear "${text}"` });
const talk = async () => (await flujo.api().openChat(chat, {})).messages;
const missing = async () => (await talk()).flatMap(({ missingApps = [] }) => missingApps);
const status = () => flujo.withApps((apps) => apps.getServerStatus(app));
/** The laptop answers again, and FLUJO notices it. */
const comesBack = async () => {
  refusal = undefined;
  await flujo.withApps(() => flujo.part<typeof import('@/backend/services/mcp/startAppsOf')>('backend/services/mcp/startAppsOf').startAppsOf(LAPTOP));
  expect(await status()).toMatchObject({ status: 'connected' });
};
const send = (text: string, setup: ChatSetup) => flujo.api().sendMessage(chat, { clientId: text.replaceAll(' ', '-'), text, when: 'after', setup });
const withAgent = (): ChatSetup => ({ answerer: { kind: 'agent', id: agent, name: agent }, apps: [], level: 'never' });

function answerOf({ id, method, params }: { id?: number; method: string; params?: { protocolVersion?: string } }): object | undefined {
  if (id === undefined) return undefined;
  const results: Record<string, object> = {
    initialize: { protocolVersion: params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'laptop', version: '1' } },
    'tools/list': { tools: [{ name: 'echo', inputSchema: { type: 'object' } }] },
    'tools/call': { content: [{ type: 'text', text: 'answer of the laptop' }] },
  };
  return { jsonrpc: '2.0', id, ...(results[method] ? { result: results[method] } : { error: { code: -32601, message: 'Method not found' } }) };
}

/** What the laptop answers, whichever way it is asked. */
function mockLaptopAnswers(method: string, asked: string, hasKey = true): { status: number; body?: object } {
  if (refusal && !(refusal.unlessKey && hasKey)) return refusal;
  if (method !== 'POST') return { status: 405 };
  const body = answerOf(JSON.parse(asked));
  return { status: body ? 200 : 202, body };
}

beforeAll(async () => {
  flujo = await RealChatServer.start();
  relay = createServer(async (request, response) => {
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part as Buffer);
    const { status: code, body } = mockLaptopAnswers(request.method!, Buffer.concat(parts).toString('utf8'), Boolean(request.headers.authorization));
    response.writeHead(code, { 'Content-Type': 'application/json' }).end(body && JSON.stringify(body));
  });
  await new Promise<void>(resolve => relay.listen(0, '127.0.0.1', resolve));
  process.env.FLUJO_BASE_URL = `http://127.0.0.1:${(relay.address() as AddressInfo).port}`;
  const laptop = {
    machineId: LAPTOP, card: { machineId: LAPTOP, name: 'Laptop', publicKey: 'key', addresses: [] }, scopesGranted: [], scopesHeld: ['tools'],
    pairedAt: SINCE, unreachableSince: SINCE,
  } as unknown as FleetLinkRecord;
  await flujo.part<typeof import('@/backend/services/fleet/linkStore')>('backend/services/fleet/linkStore')
    .mutateLinks(() => ({ links: [laptop], result: undefined }));
});
afterEach(async () => { flujo.ai.finishAll(); await flujo.rest(); });
afterAll(async () => { relay.closeAllConnections(); relay.close(); await flujo.close(); });

beforeEach(async () => {
  tests += 1;
  [chat, agent, app] = ['chat', 'agent', 'app'].map(name => `${name}-${tests}`);
  refusal = undefined;
  await flujo.withApps((apps) => apps.updateServerConfig(app, {
    name: app, transport: 'streamable', serverUrl: `http://127.0.0.1:${(relay.address() as AddressInfo).port}/api/fleet/machines/${LAPTOP}/mcp/echo`, disabled: false,
  } as never, { add: true }));
  const node = (name: string, type: string, properties: object = {}) => ({ id: name, type, position: { x: 0, y: 0 }, data: { label: name, type, properties } });
  expect(await flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow').flowService.saveFlow({
    id: agent, name: agent,
    nodes: [
      node('start', 'start'), node('work', 'process', { boundModel: 'played', promptTemplate: 'You help.' }), node('app', 'mcp', { boundServer: app, enabledTools: ['echo'] }),
    ],
    edges: [
      { id: 'start-work', source: 'start', target: 'work', data: { edgeType: 'standard' } }, { id: 'app-work', source: 'app', target: 'work', data: { edgeType: 'mcp' } },
    ],
  } as unknown as Flow)).toMatchObject({ success: true });
  flujo.ai.thinks = true;
});

describe.each(WAYS)('while the laptop %s', (_, answer, code, more = {}) => {
  const away = { machineId: LAPTOP, app: expect.stringMatching(/^app-/), machine: 'Laptop', code, said: expect.any(String), since: SINCE, ...more };

  it('a chat goes on without its app, says why, and has it again when the laptop is back', async () => {
    refusal = answer;
    await send('begin', withAgent());
    await heard('begin');
    expect(flujo.ai.told.at(-1)).toContain('is on the computer');
    expect(await missing()).toEqual([{ name: app, why: 'away', away }]);
    expect(await status()).toMatchObject({ status: 'error', errorCode: code, away });

    await comesBack();
    await flujo.ai.goOn('begin', 'All done.');
    await waitUntil(async () => (await talk()).some(({ content }) => content === 'All done.'), { waitingFor: 'the answer' });
    await send('and again', withAgent());
    await flujo.ai.goOn('and again', [{ name: encodeToolName(), args: {} }]);
    await heard('answer of the laptop');
  });

  it('a new chat starts with its app chosen, and has it when the laptop is back', async () => {
    refusal = answer;
    const chosen: ChatSetup = { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [{ server: app }], level: 'never' };
    await send('hello', chosen);
    await heard('hello');
    expect(await missing()).toContainEqual({ name: app, why: 'away', away });

    await comesBack();
    await flujo.ai.goOn('hello', 'Hello.');
    await waitUntil(async () => (await talk()).some(({ content }) => content === 'Hello.'), { waitingFor: 'the answer' });
    await send('use it', chosen);
    await flujo.ai.goOn('use it', [{ name: encodeToolName(), args: {} }]);
    await heard('answer of the laptop');
  });

  it('an automation ends its work without the app', async () => {
    refusal = answer;
    const scheduler = flujo.part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler').getSchedulerService();
    const { execution } = await scheduler.create({
      name: agent, flowId: agent, prompt: 'Look around.', enabled: false, trigger: { type: 'schedule', cron: '0 0 1 1 *' },
    } as never);
    const run = scheduler.runNow(execution!.id);
    await flujo.ai.goOn('Look around.', 'Looked.');
    expect((await run).record).toMatchObject({ status: 'completed', outputText: 'Looked.' });
    expect(flujo.ai.told.at(-1)).toContain('is on the computer');
  });
});

it('an app gets a new key when its laptop was disconnected and connected again', async () => {
  refusal = { ...refusedWith('NOT_USED_HERE'), unlessKey: true };
  await flujo.withApps((apps) => apps.connectServer(app));
  await waitUntil(async () => (await status()).status === 'connected', { waitingFor: 'the app with its new key' });
});

it('an app says that its laptop is not connected any more', async () => {
  const { mutateLinks } = flujo.part<typeof import('@/backend/services/fleet/linkStore')>('backend/services/fleet/linkStore');
  const revoke = (revokedAt?: string) => mutateLinks(links => ({ links: links.map(link => ({ ...link, revokedAt })), result: undefined }));
  await flujo.withApps((apps) => apps.connectServer(app));
  await revoke(new Date().toISOString());
  refusal = refusedWith('NOT_LINKED');
  await flujo.withApps(() => flujo.part<typeof import('@/backend/services/mcp/startAppsOf')>('backend/services/mcp/startAppsOf').lookAtAppsOf(LAPTOP));
  expect(await status()).toMatchObject({ status: 'error', errorCode: 'NOT_LINKED', away: { machine: 'Laptop', code: 'NOT_LINKED' } });
  await revoke();
});

it.each(['ai', 'agent'] as const)('a chat with an %s that began while the laptop is away keeps its app through a change of its setup', async (kind) => {
  refusal = refusedWith('PEER_UNREACHABLE');
  const answerer: ChatSetup['answerer'] = { kind, id: 'played', name: 'played' };
  if (kind === 'agent') {
    answerer.id = `plain-${agent}`;
    const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
    const plain = (await flowService.getFlow(agent))!;
    expect(await flowService.saveFlow({
      ...plain, id: answerer.id, name: answerer.id, nodes: plain.nodes.filter(({ type }) => type !== 'mcp'), edges: plain.edges.filter(({ source }) => source !== 'app'),
    })).toMatchObject({ success: true });
  }
  const chosen: ChatSetup = { answerer, apps: [{ server: app }], level: 'never' };
  await send('hello', chosen);
  await flujo.ai.goOn('hello', 'Hello.');
  await waitUntil(async () => (await talk()).some(({ content }) => content === 'Hello.'), { waitingFor: 'the answer' });
  const changed: ChatSetup = { ...chosen, instructions: 'Answer in rhyme.' };
  expect(await flujo.api().changeSetup(chat, changed)).toMatchObject({ setup: { apps: [{ server: app }] } });

  await comesBack();
  await send('use it', changed);
  await flujo.ai.goOn('use it', [{ name: encodeToolName(), args: {} }]);
  await heard('answer of the laptop');
});

it('does not try for long to reach a laptop that has been away, and has its app again when it is back unnoticed', async () => {
  refusal = refusedWith('PEER_UNREACHABLE');
  await send('begin', withAgent());
  await flujo.ai.goOn('begin', 'All done.');
  await waitUntil(async () => (await talk()).some(({ content }) => content === 'All done.'), { waitingFor: 'the answer' });
  refusal = undefined;
  await send('and again', withAgent());
  await heard('and again');
  expect(JSON.stringify(flujo.ai.told.at(-1))).toContain('All done.');
  await waitUntil(async () => (await status()).status === 'connected', { waitingFor: 'the app to start beside the work' });
  await flujo.ai.goOn('and again', 'Done again.');
  await waitUntil(async () => (await talk()).some(({ content }) => content === 'Done again.'), { waitingFor: 'the answer' });
  await send('once more', withAgent());
  await flujo.ai.goOn('once more', [{ name: encodeToolName(), args: {} }]);
  await heard('answer of the laptop');
});

it('asks to sign in only when the app itself asks for it', async () => {
  refusal = { status: 401, body: { error: 'unauthorized' } };
  await send('begin', withAgent());
  await heard('begin');
  expect(await missing()).toEqual([{ name: app, why: 'sign_in' }]);
});
