/**
 * A linked machine gives its request a number. When the line to it breaks, the run here goes on, also after a restart of
 * this FLUJO, and the same number again tells what became of it: nothing begins a second time.
 */
import { FLEET_ASK_METADATA, FLEET_ASK_NOT_KNOWN } from '@/shared/fleetModels';
import { FLEET_HEADERS } from '@/shared/types/fleet';
import type { ResponseObject } from '@/shared/openaiResponses/wire';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(60_000);

const ASKER = `m_${'a'.repeat(26)}`;
const NOTE = { type: 'function', name: 'note', description: 'Writes a note.', parameters: { type: 'object', properties: { text: { type: 'string' } } } };

let server: RealChatServer;
beforeAll(async () => {
  server = await RealChatServer.start();
  server.ai.thinks = true;
  const { mutateLinks } = server.part<typeof import('@/backend/services/fleet/linkStore')>('backend/services/fleet/linkStore');
  await mutateLinks(() => ({
    links: [{
      machineId: ASKER, card: { machineId: ASKER, publicKey: 'key', name: 'Asker' }, pairedAt: new Date().toISOString(),
      scopesGranted: ['models'], scopesHeld: ['models'],
    } as never],
    result: undefined,
  }));
});
afterAll(() => server.close());

async function post(path: string, body: object, signal?: AbortSignal): Promise<Response> {
  const { mintFleetInternalToken } = server.part<typeof import('@/backend/services/fleet/internalAuth')>('backend/services/fleet/internalAuth');
  return fetch(path, {
    method: 'POST', signal, body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', [FLEET_HEADERS.internal]: await mintFleetInternalToken(ASKER, ['models']) },
  });
}

const ask = (number: string, more: object, signal?: AbortSignal) => post('/v1/responses', {
  model: 'flow-Agent', stream: true, metadata: { fleetAgent: 'true', requireApproval: 'false', [FLEET_ASK_METADATA]: number }, ...more,
}, signal);

async function endOf(answer: Response): Promise<ResponseObject> {
  const events = (await answer.text()).split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
  return events.at(-1).response;
}

const textOf = ({ output }: ResponseObject) => output.flatMap(item => item.type === 'message' ? item.content.map(({ text }) => text) : []).join('');
const callsOf = ({ output }: ResponseObject) => output.flatMap(item => item.type === 'function_call' ? [item.call_id] : []);

/** Asks, and loses the line while the AI thinks. */
async function askAndLoseTheLine(number: string, more: object, about: string): Promise<void> {
  const line = new AbortController();
  const answer = await ask(number, more, line.signal);
  const read = answer.text().catch(() => undefined);
  await waitUntil(() => server.ai.isThinkingAbout(about), { waitingFor: 'the AI to be asked' });
  line.abort();
  await read;
}

const askedAbout = (about: string) => server.ai.told.filter(told => told.includes(about)).length;

it('tells the whole answer of a run that went on when the line broke, as often as it is asked', async () => {
  await askAndLoseTheLine('resp_line', { input: 'about lines' }, 'about lines');
  const again = await ask('resp_line', {});
  const ended = endOf(again);
  await server.ai.goOn('about lines', 'The whole answer.');
  expect(await ended).toMatchObject({ id: 'resp_line', status: 'completed', flujo_fleet_agent: { kept: true, status: 'completed' } });
  const later = await endOf(await ask('resp_line', { input: 'about lines' }));
  expect([textOf(await ended), textOf(later), later.status]).toEqual(['The whole answer.', 'The whole answer.', 'completed']);
  expect(askedAbout('about lines')).toBe(1);
});

it('says that it never got a request with this number, and begins nothing', async () => {
  const answer = await ask('resp_never', {});
  expect([answer.status, (await answer.json()).error.code]).toEqual([404, FLEET_ASK_NOT_KNOWN]);
});

it('goes on after a restart, with the tools of the machine that asked, and hands out a call again under its number', async () => {
  const request = { input: 'about restarts', tools: [NOTE] };
  await askAndLoseTheLine('resp_first', request, 'about restarts');
  await server.restart();
  const first = ask('resp_first', {}).then(endOf);
  await server.ai.goOn('about restarts', [{ name: 'note', args: { text: 'one' } }]);
  const [call] = callsOf(await first);
  expect(call).toMatch(/^call_flujo_/);

  await server.restart();
  expect(callsOf(await endOf(await ask('resp_first', {})))).toEqual([call]);

  const result = { previous_response_id: 'resp_first', tools: [NOTE], input: [{ type: 'function_call_output', call_id: call, output: 'WRITTEN-1' }] };
  await askAndLoseTheLine('resp_second', result, 'WRITTEN-1');
  const rest = ask('resp_second', {}).then(endOf);
  await server.ai.goOn('WRITTEN-1', 'All noted.');
  expect([textOf(await rest), (await rest).status, callsOf(await rest)]).toEqual(['All noted.', 'completed', []]);
  expect(askedAbout('WRITTEN-1')).toBe(1);
  expect((await ask('resp_first', {})).status).toBe(404);
});

it('brings a request into the conversation it names, with only the new message', async () => {
  const first = ask('resp_named', { input: 'about names' }).then(endOf);
  await server.ai.goOn('about names', 'The first answer.');
  const { conversationId } = (await first as ResponseObject & { flujo_fleet_agent: { conversationId: string } }).flujo_fleet_agent;
  const metadata = { fleetAgent: 'true', [FLEET_ASK_METADATA]: 'resp_named_2', conversationId };
  const second = ask('', { input: 'and then?', metadata }).then(endOf);
  await server.ai.goOn('and then?', 'The second answer.');
  expect(await second).toMatchObject({ id: 'resp_named_2', flujo_fleet_agent: { conversationId } });
  const { messages } = await server.api().openChat(conversationId, {});
  expect(messages.map(({ content }) => content)).toEqual(['about names', 'The first answer.', 'and then?', 'The second answer.']);
});

it('stops the run when the machine that asked says so', async () => {
  await askAndLoseTheLine('resp_stop', { input: 'about stops' }, 'about stops');
  expect((await post('/v1/responses/resp_stop/cancel', {})).status).toBe(200);
  await server.rest();
  expect((await ask('resp_stop', {})).status).toBe(404);
});
