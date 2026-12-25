/**
 * The card Test of a Fleet model (#1954): the same tool round trip as every other model. The test tool travels to
 * the machine that runs the model, the model there calls it, the call comes back and runs here, and the model must
 * answer with the receipt only the tool's result holds. Nothing is skipped for Fleet models: a machine too old to
 * run the chat's tools fails the test and says so.
 */
jest.mock('@/backend/services/fleet/patientFetch', () => ({ patientFetch: jest.fn() }));
jest.mock('@/backend/services/fleet/localOrigin', () => ({ localOrigin: () => 'http://127.0.0.1:4321' }));
jest.mock('@/backend/services/fleet/links', () => ({
  getLink: jest.fn(async () => ({
    machineId: 'm_abcdefghijklmnopqrstuvwxyz', localName: 'Fly.io 1', scopesGranted: [], scopesHeld: ['models'], pairedAt: '',
    card: { protocol: 1, machineId: 'm_abcdefghijklmnopqrstuvwxyz', publicKey: 'k', name: 'fly', kind: 'fly', flujoVersion: '3.51.1', platform: 'linux', addresses: [], issuedAt: '' },
  })),
  linkName: (link: { localName?: string }) => link.localName,
}));
jest.mock('@/backend/services/fleet/identity', () => ({ getThisMachine: async () => ({ card: { name: 'Laptop' } }) }));

import type { Model } from '@/shared/types/model';
import { FLEET_CALLER_TOOLS_SINCE } from '@/shared/fleetModels';
import { patientFetch } from '@/backend/services/fleet/patientFetch';
import { testModelToolConnection } from '@/backend/services/model/testToolConnection';

const ONE = 'm_abcdefghijklmnopqrstuvwxyz';
const model = {
  id: `fleet:${ONE}:0123456789ab`, name: 'model-Claude Haiku', displayName: 'Claude Haiku · Fly.io 1', provider: 'fleet', adapter: 'fleet',
  baseUrl: `http://127.0.0.1:4321/api/fleet/machines/${ONE}/v1`,
  fleet: { machineId: ONE, offered: 'Claude Haiku', callAs: 'model-Claude Haiku', kind: 'model' },
} as Model;

function events(...list: Array<Record<string, unknown>>): Response {
  return new Response(list.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
    { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const mark = { conversationId: 'b-test' };

/** A machine that runs the model there: the model calls the offered tool once, then answers with what it returned. */
function standInMachine(): void {
  jest.mocked(patientFetch).mockImplementation(async (_url, init) => {
    const body = JSON.parse(String(init!.body)) as { input: Array<Record<string, any>>; tools?: Array<{ name: string }>; previous_response_id?: string };
    if (!body.previous_response_id) {
      const ask = String(body.input.at(-1)!.content[0].text);
      const requestId = /requestId "([^"]+)"/.exec(ask)![1];
      const call = { type: 'function_call', id: 'fc_1', call_id: 'call_flujo_1', name: body.tools![0].name, arguments: JSON.stringify({ requestId, payload: { values: [2, 3] } }), status: 'completed' };
      return events(
        { type: 'response.created', response: { id: 'resp_1', status: 'in_progress', output: [], flujo_fleet_agent: mark } },
        { type: 'response.output_item.done', item: call },
        { type: 'response.completed', response: { id: 'resp_1', status: 'completed', output: [call], flujo_fleet_agent: { ...mark, status: 'awaiting_caller_tools' } } },
      );
    }
    const output = String(body.input[0].output);
    const receipt = JSON.parse(output).receipt as string;
    return events(
      { type: 'response.output_text.delta', delta: receipt },
      { type: 'response.completed', response: { id: 'resp_2', status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: receipt }] }], flujo_fleet_agent: { ...mark, status: 'completed' } } },
    );
  });
}

beforeEach(() => jest.clearAllMocks());

it('passes when the call of the test tool really comes back and its receipt reaches the model there, for a chat and for an app', async () => {
  standInMachine();
  const attempt = await testModelToolConnection(model, 'flujo-fleet-relay-key');
  expect(attempt).toMatchObject({ ok: true });
  const asked = jest.mocked(patientFetch).mock.calls.map(([url, init]) => ({ url: String(url), continues: Boolean(JSON.parse(String(init!.body)).previous_response_id) }));
  expect(asked).toEqual([false, true, false, true].map(continues => ({ url: `http://127.0.0.1:4321/api/fleet/machines/${ONE}/v1/responses`, continues })));
});

it('fails when the model there answers without calling the tool', async () => {
  jest.mocked(patientFetch).mockImplementation(async () => events(
    { type: 'response.output_text.delta', delta: 'flujo-tool-made-up' },
    { type: 'response.completed', response: { id: 'resp_3', status: 'completed', output: [], flujo_fleet_agent: { ...mark, status: 'completed' } } },
  ));
  expect(await testModelToolConnection(model, 'k')).toMatchObject({ ok: false });
});

it(`fails on a machine too old for the chat's tools, saying it needs FLUJO ${FLEET_CALLER_TOOLS_SINCE} or newer`, async () => {
  jest.mocked(patientFetch).mockImplementation(async () => new Response(JSON.stringify({
    error: { message: 'Tool definitions are not supported for this model via the direct completion endpoint.', type: 'invalid_request_error', code: 'tools_not_supported_for_this_model' },
  }), { status: 400, headers: { 'content-type': 'application/json' } }));
  const attempt = await testModelToolConnection(model, 'k');
  expect(attempt).toMatchObject({ ok: false, error: { message: `Fly.io 1 needs FLUJO ${FLEET_CALLER_TOOLS_SINCE} or newer for tools; update it on the page Machines.` } });
});
