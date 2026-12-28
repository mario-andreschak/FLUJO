/** @jest-environment node */
/**
 * Who may choose a meeting's participants over the API, and what a refusal says: a pick from a linked machine follows
 * the rule of "Use here" (it adds a model), a Persona or an outside agent needs this machine's own page, and a refused
 * action answers with its reason and status on every route.
 */
const stored = { id: 'meeting_1', status: 'draft', participants: [{ id: 'p1', name: 'One', flowId: 'flow-one' }] };

jest.mock('flujo-factory/team', () => jest.requireActual('../ultrateam/fakeFactoryTeam'), { virtual: true });
jest.mock('@/backend/execution/meeting', () => ({
  meetingEngine: {
    create: jest.fn(), createConsult: jest.fn(), addParticipant: jest.fn(), start: jest.fn(), resume: jest.fn(),
    promoteConsultToMeeting: jest.fn(), commissionTeam: jest.fn(), messageParticipants: jest.fn(), worksForSomebodyElse: jest.fn(),
  },
}));
jest.mock('@/backend/services/meetings/store', () => ({
  ...jest.requireActual('@/backend/services/meetings/store'),
  getMeeting: async () => stored,
}));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null }));

import { NextRequest } from 'next/server';
import { meetingEngine } from '@/backend/execution/meeting';
import { MeetingActionError } from '@/backend/execution/meeting/meetingAccess';
import { UltrateamActionError } from '@/backend/services/ultrateam/teamErrors';
import { POST as create } from '@/app/v1/meetings/route';
import { POST as consult } from '@/app/v1/meetings/consult/route';
import { POST as addParticipant } from '@/app/v1/meetings/[meetingId]/participants/route';
import { POST as start } from '@/app/v1/meetings/[meetingId]/start/route';
import { POST as resume } from '@/app/v1/meetings/[meetingId]/resume/route';
import { POST as promote } from '@/app/v1/meetings/[meetingId]/promote/route';
import { POST as startTeam } from '@/app/v1/meetings/[meetingId]/teams/route';
import { POST as intervene } from '@/app/v1/meetings/[meetingId]/interventions/route';

const engine = meetingEngine as unknown as Record<'create' | 'createConsult' | 'addParticipant' | 'start' | 'resume' | 'promoteConsultToMeeting' | 'commissionTeam' | 'messageParticipants' | 'worksForSomebodyElse', jest.Mock>;
const params = { params: Promise.resolve({ meetingId: 'meeting_1' }) };
const OWNER = { 'x-flujo-owner-action': '1' };
const fleet = { name: 'Far', fleet: { machineId: 'm_abcdefghijklmnopqrstuvwxyz', target: 'flow-Builder', targetKind: 'agent' } };

function request(body: unknown, headers: Record<string, string> = {}, host = 'localhost:4200'): NextRequest {
  return new NextRequest(`http://${host}/v1/meetings`, { method: 'POST', headers: { host, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
}

const choosing: Array<[string, jest.Mock, (seat: unknown, headers?: Record<string, string>, host?: string) => Promise<Response>]> = [
  ['create', engine.create, (seat, headers, host) => create(request({ title: 'T', openingPrompt: 'Q', participants: [seat] }, headers, host))],
  ['consult', engine.createConsult, (seat, headers, host) => consult(request({ conversationId: 'chat-1', participants: [seat] }, headers, host))],
  ['participants', engine.addParticipant, (seat, headers, host) => addParticipant(request(seat, headers, host), params)],
];

beforeEach(() => {
  for (const mock of Object.values(engine)) mock.mockReset().mockResolvedValue(stored);
  engine.worksForSomebodyElse.mockReturnValue(false);
});

describe.each(choosing)('%s', (_name, action, call) => {
  it('takes a pick from a linked machine only as an owner action of this machine', async () => {
    expect((await call(fleet)).status).toBe(403);
    expect((await call(fleet, OWNER, 'evil.example')).status).toBe(403);
    expect(action).not.toHaveBeenCalled();
    expect((await call(fleet, OWNER)).status).toBe(201);
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('takes an outside agent or a Persona only from this machine, and a saved model without more', async () => {
    for (const seat of [{ name: 'Far', a2a: { peerId: 'peer_1' } }, { name: 'Jim', personaId: 'persona_jim' }]) {
      expect((await call(seat, {}, 'evil.example')).status).toBe(403);
      expect(action).not.toHaveBeenCalled();
      expect((await call(seat)).status).toBe(201);
      action.mockClear();
    }
    expect((await call({ name: 'Far', modelId: 'fleet:m1' })).status).toBe(201);
  });
});

it.each([
  ['ask', 7], ['upToMessageId', { id: 'm' }], ['id', 7], ['id', ''],
])('consult answers a wrong %s with what is wrong', async (field, value) => {
  const response = await consult(request({ conversationId: 'chat-1', participants: [{ name: 'A', flowId: 'f' }], [field]: value }));
  expect(response.status).toBe(400);
  expect((await response.json()).error).toMatch(new RegExp(`^${field} is `));
  expect(engine.createConsult).not.toHaveBeenCalled();
});

it.each([
  [409, new Error('Meeting already exists: mine')],
  [409, new UltrateamActionError('There is no AI called "big" here.', 409)],
  [404, new Error('Origin conversation "chat-1" was not found.')],
  [400, new Error('Participant flow f has no Start node.')],
  [400, new Error('participants[0].name is required')],
  [400, new Error('Participant Persona jim is not ready.')],
  [400, new Error('Participant Persona jim is disabled.')],
  [400, new Error('Participant Persona jim is pending deletion.')],
  [400, new Error('Participant Persona jim has multiple Behaviors for slot primary.')],
])('consult answers %s with the reason the person can act on: %s', async (status, error) => {
  engine.createConsult.mockRejectedValue(error);
  const response = await consult(request({ conversationId: 'chat-1', participants: [{ name: 'A', flowId: 'f' }] }));
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error: error.message });
});

it('consult asks the AI FLUJO picks when nobody is named, and refuses an empty choice', async () => {
  expect((await consult(request({ conversationId: 'chat-1' }))).status).toBe(201);
  expect(engine.createConsult.mock.calls[0][0]).toEqual({ conversationId: 'chat-1' });
  expect((await consult(request({ conversationId: 'chat-1', participants: [] }))).status).toBe(400);
  expect(engine.createConsult).toHaveBeenCalledTimes(1);
});

it('consult names the reason in a word the page can act on', async () => {
  engine.createConsult.mockRejectedValue(new MeetingActionError('There is no other AI.', 409, 'no_other_ai'));
  const response = await consult(request({ conversationId: 'chat-1' }));
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: 'There is no other AI.', code: 'no_other_ai' });
});

it('consult keeps the text of an unknown error for the log', async () => {
  const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  engine.createConsult.mockRejectedValue(new Error('EPERM: rename C:\private\meetings'));
  const response = await consult(request({ conversationId: 'chat-1', participants: [{ name: 'A', flowId: 'f' }] }));
  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({ error: 'Failed to start consult.' });
  expect(logged.mock.calls.flat().join(' ')).toContain('EPERM');
  logged.mockRestore();
});

it.each<[string, jest.Mock, () => Promise<Response>]>([
  ['create', engine.create, () => create(request({ title: 'T', openingPrompt: 'Q', participants: [{ name: 'A', flowId: 'f' }] }))],
  ['consult', engine.createConsult, () => consult(request({ conversationId: 'chat-1', participants: [{ name: 'A', flowId: 'f' }] }))],
  ['participants', engine.addParticipant, () => addParticipant(request({ name: 'A', flowId: 'f' }), params)],
  ['start', engine.start, () => start(request({}), params)],
  ['resume', engine.resume, () => resume(request({}), params)],
  ['promote', engine.promoteConsultToMeeting, () => promote(request({}), params)],
  ['teams', engine.commissionTeam, () => startTeam(request({ goal: 'G', members: [] }), params)],
  ['interventions', engine.messageParticipants, () => intervene(request({ content: 'Hello' }), params)],
])('%s answers a refused action with its reason', async (_name, action, call) => {
  action.mockRejectedValue(new MeetingActionError('Only the person here may do that.', 403));
  const response = await call();
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: 'Only the person here may do that.' });
});
