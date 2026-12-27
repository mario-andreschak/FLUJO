/** The line to another computer broke while its FLUJO was asked something: nothing comes back, no error either. */
jest.mock('node:timers/promises', () => ({ setTimeout: async (_: number, __: undefined, { signal }: { signal: AbortSignal }) => signal.throwIfAborted() }));
jest.mock('@/backend/services/fleet/links', () => ({ getLink: async (machineId: string) => ({ machineId }), linkName: () => 'Laptop' }));
jest.mock('@/backend/services/fleet/client', () => ({ machineAnswers: jest.fn() }));

import { machineAnswers } from '@/backend/services/fleet/client';
import { fetchFromThere } from '@/backend/services/mcp/appsThere';

const APP = `http://127.0.0.1:4200/api/fleet/machines/m_${'a'.repeat(26)}/mcp/notes`;
const answers = jest.mocked(machineAnswers);
const ask = (method: string) => fetchFromThere(APP, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method }) });
let answer: (response: Response) => void;

beforeEach(() => {
  answers.mockReset();
  jest.spyOn(globalThis, 'fetch').mockImplementation((_, init) => new Promise((resolve, reject) => {
    answer = resolve;
    init?.signal?.addEventListener('abort', () => reject(init.signal!.reason as Error));
  }));
});
afterEach(() => jest.restoreAllMocks());

it.each(['tools/list', 'server/discover', 'initialize'])('ends the wait for %s as soon as the computer does not answer', async (method) => {
  answers.mockResolvedValueOnce(true).mockResolvedValue(false);
  await expect(ask(method)).rejects.toMatchObject({ problem: { code: 'PEER_UNREACHABLE' }, message: 'Laptop cannot be reached right now.' });
  expect(answers).toHaveBeenCalledTimes(2);
});

it('waits for the list of a computer that is only slow', async () => {
  answers.mockImplementation(async () => {
    if (answers.mock.calls.length === 5) answer(new Response('{}'));
    return true;
  });
  await expect(ask('tools/list')).resolves.toMatchObject({ status: 200 });
});

it('leaves a tool at work alone, however long it takes', async () => {
  const called = ask('tools/call');
  answer(new Response('{}'));
  await called;
  expect(answers).not.toHaveBeenCalled();
});

it.each(['initialize', 'tools/call'])('says of an app that is switched off there that it is, not that its address is wrong: %s', async (method) => {
  const asked = ask(method);
  answer(Response.json({ error: "MCP server 'notes' is not found or not exposed." }, { status: 404 }));
  await expect(asked).rejects.toMatchObject({ problem: { code: 'APP_OFF_THERE' }, message: 'This app is switched off there, or it is no longer there.' });
});
