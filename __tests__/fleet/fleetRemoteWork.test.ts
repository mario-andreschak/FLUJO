/**
 * Work on another machine (#1890): ask an agent or model there and get its answer, start a team there and look
 * after it. The fleet link is mocked; what goes over it and what comes back are checked.
 */

jest.mock('@/backend/services/fleet/client', () => ({ fleetJson: jest.fn(), fleetFetch: jest.fn() }));
jest.mock('@/backend/services/fleet/links', () => ({ ...jest.requireActual('@/backend/services/fleet/links'), getLink: jest.fn() }));

import { LONGEST_CALL_MS } from '@/backend/services/fleet/patientFetch';
import type { FleetOffers } from '@/shared/types/fleet';
import { fleetFetch, fleetJson } from '@/backend/services/fleet/client';
import { getLink } from '@/backend/services/fleet/links';
import {
  askMachine, changeTeamOn, checkTeamWorkspace, readTeamOn, startTeamOn, teamEventsOn, teamOn, validateAsk, validateTeamChange, validateTeamStart,
} from '@/backend/services/fleet/remoteWork';
import { isDescriptionCurrent, startDescribeRead } from '@/backend/services/fleet/describeFreshness';
import { FleetError } from '@/backend/services/fleet/errors';
import { recentFleetEvents } from '@/backend/services/fleet/events';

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
    expect(fleetFetch).toHaveBeenCalledWith(MACHINE, '/v1/chat/completions', expect.objectContaining({ method: 'POST', timeoutMs: LONGEST_CALL_MS }));
    expect(sentBody()).toEqual({ model: 'flow-FLUJO', messages: [{ role: 'user', content: 'Build it' }], stream: false });
  });

  it('finds a model by name, continues a conversation and joins text parts', async () => {
    jest.mocked(fleetFetch).mockResolvedValue(chatAnswer([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]));
    const result = await askMachine(MACHINE, validateAsk({ message: 'x', model: 'qwen', conversationId: 'c-1', timeoutSeconds: 1 }));
    expect(result.answer).toBe('ab');
    expect(sentBody()).toMatchObject({ model: 'model-Qwen', metadata: { conversationId: 'c-1', appendMessages: 'true' } });
    expect(jest.mocked(fleetFetch).mock.calls[0][2]!.timeoutMs).toBe(1_000);
  });

  it('names what is missing and passes the other side\'s own words on', async () => {
    await expect(askMachine(MACHINE, { message: 'x', agent: 'Nobody' }))
      .rejects.toMatchObject({ problem: expect.objectContaining({ code: 'INVALID_REQUEST', message: 'That machine has no agent called "Nobody".' }) });
    jest.mocked(fleetFetch).mockResolvedValue(new Response(JSON.stringify({ error: { message: 'Model quota exceeded' } }), { status: 429 }));
    await expect(askMachine(MACHINE, { message: 'x', agent: 'flow-Writer' }))
      .rejects.toMatchObject({ problem: expect.objectContaining({ code: 'PEER_REFUSED', message: 'GPU Box could not answer.', detail: 'Model quota exceeded' }) });
  });

  it('passes a question of 300,000 characters and an answer of 6 million on whole', async () => {
    const message = 'q'.repeat(300_000), content = 'a'.repeat(6_000_000);
    jest.mocked(fleetFetch).mockResolvedValue(Response.json({ choices: [{ message: { content } }] }));
    const result = await askMachine(MACHINE, validateAsk({ message, agent: 'flow-Writer' }));
    expect(result.answer).toHaveLength(content.length);
    expect(JSON.parse(String(jest.mocked(fleetFetch).mock.calls[0][2]!.body)).messages[0].content).toBe(message);
  });

  it('stops the work there when the caller stops', async () => {
    const stopped = new AbortController();
    jest.mocked(fleetFetch).mockResolvedValue(Response.json({ choices: [] }));
    await askMachine(MACHINE, { message: 'x', agent: 'flow-Writer' }, stopped.signal);
    stopped.abort();
    expect(jest.mocked(fleetFetch).mock.calls[0][2]!.signal!.aborted).toBe(true);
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
    const request = validateTeamStart({ goal: 'Ship it', members: [{ name: 'Ada', role: 'tests', model: 'Qwen' }], checklist: ['green'], folder: '/home/me/docs' });
    expect(request.folder).toBe('/home/me/docs');
    const before = startDescribeRead();
    expect(await startTeamOn(MACHINE, request)).toEqual({ machineId: MACHINE, teamId: TEAM, conversationId: 'c-9' });
    expect(fleetJson).toHaveBeenCalledWith(MACHINE, '/api/ultrateam', expect.objectContaining({ method: 'POST' }));
    expect(JSON.parse(jest.mocked(fleetJson).mock.calls[0][2]!.body as string)).toEqual(request);
    expect(isDescriptionCurrent(before, MACHINE)).toBe(false);
  });

  it('refuses a team without members and an answer without a team id', async () => {
    expect(() => validateTeamStart({ goal: 'x', members: [] })).toThrow('at least one member');
    const members = Array.from({ length: 40 }, (_, index) => ({ name: `m${index}`, role: 'tests' }));
    expect(validateTeamStart({ goal: 'g'.repeat(100_000), members }).members).toHaveLength(40);
    jest.mocked(fleetJson).mockResolvedValue({ error: 'nope' });
    await expect(startTeamOn(MACHINE, { goal: 'x', members: [{ name: 'a', role: 'b' }] }))
      .rejects.toMatchObject({ problem: expect.objectContaining({ code: 'PEER_REFUSED' }) });
  });

  it('reads, messages and stops a team', async () => {
    jest.mocked(fleetJson).mockResolvedValue({ team: { id: TEAM, status: 'running' } });
    expect(await teamOn(MACHINE, TEAM, 'status')).toEqual({ team: { id: TEAM, status: 'running' } });
    expect(jest.mocked(fleetJson).mock.calls[0]).toEqual([MACHINE, `/api/ultrateam/${TEAM}`]);
    await teamOn(MACHINE, TEAM, { action: 'message', text: 'Focus on tests' });
    expect(JSON.parse(jest.mocked(fleetJson).mock.calls[1][2]!.body as string)).toEqual({ action: 'message', text: 'Focus on tests' });
    await teamOn(MACHINE, TEAM, { action: 'stop' });
    expect(JSON.parse(jest.mocked(fleetJson).mock.calls[2][2]!.body as string)).toEqual({ action: 'stop' });
    await expect(teamOn(MACHINE, TEAM, { action: 'message', text: ' ' })).rejects.toMatchObject({ problem: expect.objectContaining({ code: 'INVALID_REQUEST' }) });
    await expect(teamOn(MACHINE, '../etc', 'status')).rejects.toMatchObject({ problem: expect.objectContaining({ code: 'INVALID_REQUEST' }) });
  });

  it('passes member changes on with the bodies the team API takes, in the team\'s workspace there', async () => {
    jest.mocked(fleetJson).mockResolvedValue({ team: { id: TEAM } });
    const sent = (index: number) => JSON.parse(jest.mocked(fleetJson).mock.calls[index][2]!.body as string);
    await changeTeamOn(MACHINE, TEAM, { action: 'add-member', member: { name: 'cy', role: 'builder', model: 'Qwen', extra: 'x' } as never }, 'team-b');
    expect(jest.mocked(fleetJson).mock.calls[0][1]).toBe(`/api/ultrateam/${TEAM}?workspace=team-b`);
    expect(sent(0)).toEqual({ action: 'add-member', member: { name: 'cy', role: 'builder', model: 'Qwen' } });
    await changeTeamOn(MACHINE, TEAM, { action: 'set-member', name: 'ana', model: null, effort: 'high', machineId: '', instructions: 'Docs', text: 'dropped' });
    expect(sent(1)).toEqual({ action: 'set-member', name: 'ana', model: null, effort: 'high', machineId: '', instructions: 'Docs' });
    await changeTeamOn(MACHINE, TEAM, { action: 'replace-member', name: 'ana', instructions: 'not for replace' });
    expect(sent(2)).toEqual({ action: 'replace-member', name: 'ana' });
    await changeTeamOn(MACHINE, TEAM, { action: 'retire-member', name: 'cy', model: 'x' });
    expect(sent(3)).toEqual({ action: 'retire-member', name: 'cy' });
    await changeTeamOn(MACHINE, TEAM, { action: 'stop-member', member: 'ana' });
    expect(sent(4)).toEqual({ action: 'stop-member', member: 'ana' });
    for (const bad of [{ action: 'explode' }, { action: 'set-member' }, { action: 'add-member', member: 'cy' }, { action: 'add-member', member: { role: 'builder' } }, { action: 'set-member', name: 'a', model: 5 }]) {
      expect(() => validateTeamChange(bad)).toThrow(FleetError);
    }
    expect(() => checkTeamWorkspace('../x')).toThrow('not a workspace name');
    expect(checkTeamWorkspace(null)).toBeUndefined();
  });

  it('passes a new task on, and a message about a task with the task it is about (#1918)', () => {
    expect(validateTeamChange({ action: 'add-task', name: 'ana', text: 'Fix the login page', model: 'dropped' })).toEqual({ action: 'add-task', name: 'ana', text: 'Fix the login page' });
    expect(validateTeamChange({ action: 'message', text: 'Too long', taskId: 'part-1' })).toEqual({ action: 'message', text: 'Too long', taskId: 'part-1' });
    for (const bad of [{ action: 'add-task', name: 'ana' }, { action: 'add-task', text: 'Fix it' }, { action: 'message', text: 'x', taskId: 5 }]) {
      expect(() => validateTeamChange(bad)).toThrow(FleetError);
    }
  });

  it('passes a changed task on, in full, and says when the other machine is too old for that (#1918)', async () => {
    const text = 'Fix the login page. '.repeat(3_000);
    expect(validateTeamChange({ action: 'change-task', taskId: 'part-1', text, acceptance: 'It opens', model: 'dropped' })).toEqual({ action: 'change-task', taskId: 'part-1', text, acceptance: 'It opens' });
    expect(validateTeamChange({ action: 'change-task', taskId: 'part-1', name: null })).toEqual({ action: 'change-task', taskId: 'part-1', name: null });
    expect(validateTeamChange({ action: 'change-task', taskId: 'part-1', takenBack: false })).toEqual({ action: 'change-task', taskId: 'part-1', takenBack: false });
    for (const bad of [{ action: 'change-task', text: 'x' }, { action: 'change-task', taskId: 'part-1', text: 5 }, { action: 'change-task', taskId: 'part-1', takenBack: 'yes' }]) {
      expect(() => validateTeamChange(bad)).toThrow(FleetError);
    }
    const refused = (detail: string) => jest.mocked(fleetJson).mockRejectedValueOnce(FleetError.of('PEER_REFUSED', 'The other machine refused the request.', { detail }));
    refused('400: Send JSON with "action": pause, resume, stop or add-task {name, text}.');
    await expect(changeTeamOn(MACHINE, TEAM, { action: 'change-task', taskId: 'part-1', takenBack: true })).rejects.toMatchObject({
      problem: { code: 'VERSION_MISMATCH', message: 'GPU Box runs an older FLUJO that cannot make this change to a team yet.', action: 'Update FLUJO on GPU Box.' },
    });
    refused('409: The task was not changed: it is done.');
    await expect(changeTeamOn(MACHINE, TEAM, { action: 'change-task', taskId: 'part-1', takenBack: true })).rejects.toMatchObject({ problem: { code: 'PEER_REFUSED' } });
  });

  it('asks the other machine for what was changed about one task (#1918)', async () => {
    jest.mocked(fleetJson).mockResolvedValueOnce({ team: {} });
    await readTeamOn(MACHINE, TEAM, 'team-b', 'part-1');
    const address = new URL(String(jest.mocked(fleetJson).mock.lastCall![1]), 'http://machine');
    expect(address.pathname).toBe(`/api/ultrateam/${TEAM}`);
    expect(address.searchParams.get('changesOf')).toBe('part-1');
  });

  it('reads a page of the team\'s board events there', async () => {
    jest.mocked(fleetJson).mockResolvedValue({ events: [], cursor: 'ue1:9', more: false });
    expect(await teamEventsOn(MACHINE, TEAM, { after: 'ue1:3', limit: '1000' }, 'team-b')).toEqual({ events: [], cursor: 'ue1:9', more: false });
    expect(jest.mocked(fleetJson).mock.calls[0][1]).toBe(`/api/ultrateam/${TEAM}/events?after=ue1%3A3&limit=1000&workspace=team-b`);
  });

  it('marks the map events with the team', async () => {
    jest.mocked(fleetJson).mockResolvedValueOnce({ teamId: TEAM }).mockResolvedValue({ team: {} });
    await startTeamOn(MACHINE, { goal: 'x', members: [{ name: 'a', role: 'lead' }] });
    await changeTeamOn(MACHINE, TEAM, { action: 'pause' });
    expect(recentFleetEvents(2).map(event => [event.kind, event.toMachineId, event.swarmId])).toEqual([
      ['swarm', MACHINE, TEAM], ['swarm', MACHINE, TEAM],
    ]);
    expect(recentFleetEvents(1)[0].text).toBe('Paused a team on GPU Box.');
  });
});
