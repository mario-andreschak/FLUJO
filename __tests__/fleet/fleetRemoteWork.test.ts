/**
 * Work on another machine (#1890): ask an agent or model there and get its answer, start a team there and look
 * after it. The fleet link is mocked; what goes over it and what comes back are checked.
 */

jest.mock('@/backend/services/fleet/client', () => ({ fleetJson: jest.fn(), fleetFetch: jest.fn() }));
jest.mock('@/backend/services/fleet/links', () => ({ getLink: jest.fn() }));

import type { FleetOffers } from '@/shared/types/fleet';
import { fleetFetch, fleetJson } from '@/backend/services/fleet/client';
import { getLink } from '@/backend/services/fleet/links';
import { askMachine, startTeamOn, teamOn, validateAsk, validateTeamStart } from '@/backend/services/fleet/remoteWork';

const MACHINE = 'm_abcdefghijklmnopqrstuvwxyz';
const TEAM = 'team-abc123-0123abcd';
const OFFERS: FleetOffers = {
  models: [{ id: 'q', name: 'Qwen', callAs: 'model-Qwen' }],
  agents: [{ id: 'w', name: 'Writer', callAs: 'flow-Writer' }, { id: 'default-agent', name: 'FLUJO', callAs: 'flow-FLUJO', isDefault: true }],
  tools: [],
};

const sentBody = () => JSON.parse(jest.mocked(fleetFetch).mock.calls[0][2]!.body as string);
const chatAnswer = (content: unknown, extra: Record<string, unknown> = {}) =>
  new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }], ...extra }), { status: 200 });

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(getLink).mockResolvedValue({ machineId: MACHINE, card: { name: 'GPU Box' } } as never);
  jest.mocked(fleetJson).mockImplementation(async (_id, path) => {
    if (path === '/api/fleet/offers') return structuredClone(OFFERS);
    throw new Error(`unexpected ${path}`);
  });
});

describe('askMachine', () => {
  it('asks the default agent when nothing is named and returns its answer and conversation', async () => {
    jest.mocked(fleetFetch).mockResolvedValue(chatAnswer('Done.', { conversation_id: 'c-1' }));
    const result = await askMachine(MACHINE, validateAsk({ message: 'Build it' }));
    expect(result).toEqual({ machineId: MACHINE, asked: 'flow-FLUJO', answer: 'Done.', conversationId: 'c-1' });
    expect(fleetFetch).toHaveBeenCalledWith(MACHINE, '/v1/chat/completions', expect.objectContaining({ method: 'POST', timeoutMs: 300_000 }));
    expect(sentBody()).toEqual({ model: 'flow-FLUJO', messages: [{ role: 'user', content: 'Build it' }], stream: false });
  });

  it('finds a model by name, continues a conversation and joins text parts', async () => {
    jest.mocked(fleetFetch).mockResolvedValue(chatAnswer([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]));
    const result = await askMachine(MACHINE, validateAsk({ message: 'x', model: 'qwen', conversationId: 'c-1', timeoutSeconds: 1 }));
    expect(result.answer).toBe('ab');
    expect(sentBody()).toMatchObject({ model: 'model-Qwen', metadata: { conversationId: 'c-1', appendMessages: 'true' } });
    expect(jest.mocked(fleetFetch).mock.calls[0][2]!.timeoutMs).toBe(10_000);
  });

  it('names what is missing and passes the other side\'s own words on', async () => {
    await expect(askMachine(MACHINE, { message: 'x', agent: 'Nobody' }))
      .rejects.toMatchObject({ problem: expect.objectContaining({ code: 'INVALID_REQUEST', message: 'That machine has no agent called "Nobody".' }) });
    jest.mocked(fleetFetch).mockResolvedValue(new Response(JSON.stringify({ error: { message: 'Model quota exceeded' } }), { status: 429 }));
    await expect(askMachine(MACHINE, { message: 'x', agent: 'flow-Writer' }))
      .rejects.toMatchObject({ problem: expect.objectContaining({ code: 'PEER_REFUSED', message: 'GPU Box could not answer.', detail: 'Model quota exceeded' }) });
  });

  it('gives up after the timeout with a plain message', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      jest.mocked(fleetFetch).mockImplementation((_id, _path, init) => new Promise((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => reject(new Error('aborted')));
      }));
      const asking = askMachine(MACHINE, { message: 'x', agent: 'flow-Writer', timeoutSeconds: 10 });
      const outcome = expect(asking).rejects.toMatchObject({ problem: expect.objectContaining({ code: 'PEER_TIMEOUT', message: 'GPU Box did not answer within 10 seconds.' }) });
      await jest.advanceTimersByTimeAsync(10_001);
      await outcome;
    } finally {
      jest.useRealTimers();
    }
  });

  it('refuses an empty message and an unlinked machine', async () => {
    expect(() => validateAsk({ message: '  ' })).toThrow('Send a message');
    jest.mocked(getLink).mockResolvedValue(null);
    await expect(askMachine(MACHINE, { message: 'x' })).rejects.toMatchObject({ problem: expect.objectContaining({ code: 'NOT_LINKED' }) });
  });
});

describe('teams on another machine', () => {
  it('starts a team through the other machine\'s team API', async () => {
    jest.mocked(fleetJson).mockResolvedValue({ teamId: TEAM, conversationId: 'c-9' });
    const request = validateTeamStart({ goal: 'Ship it', members: [{ name: 'Ada', role: 'tests', model: 'Qwen' }], checklist: ['green'] });
    expect(await startTeamOn(MACHINE, request)).toEqual({ machineId: MACHINE, teamId: TEAM, conversationId: 'c-9' });
    expect(fleetJson).toHaveBeenCalledWith(MACHINE, '/api/ultrateam', expect.objectContaining({ method: 'POST' }));
    expect(JSON.parse(jest.mocked(fleetJson).mock.calls[0][2]!.body as string)).toEqual(request);
  });

  it('refuses a team without members and an answer without a team id', async () => {
    expect(() => validateTeamStart({ goal: 'x', members: [] })).toThrow('between 1 and 16');
    jest.mocked(fleetJson).mockResolvedValue({ error: 'nope' });
    await expect(startTeamOn(MACHINE, { goal: 'x', members: [{ name: 'a', role: 'b' }] }))
      .rejects.toMatchObject({ problem: expect.objectContaining({ code: 'PEER_REFUSED' }) });
  });

  it('reads, messages and stops a team', async () => {
    jest.mocked(fleetJson).mockResolvedValue({ team: { id: TEAM, status: 'running' } });
    expect(await teamOn(MACHINE, TEAM, 'status')).toEqual({ team: { id: TEAM, status: 'running' } });
    expect(jest.mocked(fleetJson).mock.calls[0]).toEqual([MACHINE, `/api/ultrateam/${TEAM}`, expect.not.objectContaining({ method: 'PATCH' })]);
    await teamOn(MACHINE, TEAM, 'message', 'Focus on tests');
    expect(JSON.parse(jest.mocked(fleetJson).mock.calls[1][2]!.body as string)).toEqual({ action: 'message', text: 'Focus on tests' });
    await teamOn(MACHINE, TEAM, 'stop');
    expect(JSON.parse(jest.mocked(fleetJson).mock.calls[2][2]!.body as string)).toEqual({ action: 'stop' });
    await expect(teamOn(MACHINE, TEAM, 'message', ' ')).rejects.toMatchObject({ problem: expect.objectContaining({ code: 'INVALID_REQUEST' }) });
    await expect(teamOn(MACHINE, '../etc', 'status')).rejects.toMatchObject({ problem: expect.objectContaining({ code: 'INVALID_REQUEST' }) });
  });
});
