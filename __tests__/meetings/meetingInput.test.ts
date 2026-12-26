/** @jest-environment node */
/** A program that starts a meeting hears which field is missing or wrong. */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null }));

import { POST } from '@/app/v1/meetings/route';
import { authoredCoreFlowRef } from '@/backend/services/enduringAgents/personaComposition';
import { flowService } from '@/backend/services/flow';
import { meetingEventBus } from '@/backend/services/meetings/MeetingEventBus';
import { listMeetings } from '@/backend/services/meetings/store';
import type { FlowNode } from '@/shared/types/flow';
import { ensureWorkspaceDirs, getCurrentWorkspace } from '@/utils/workspace';
import { createPersonaFromRole } from '../enduringAgents/fixtures/personaFactory';

const ada = { name: 'Ada', flowId: 'flow-ada' };
const ben = { name: 'Ben', flowId: 'flow-ben' };
const whole = { title: 'Which name?', openingPrompt: 'Which name?', participants: [ada, ben] };

const start = async (body: unknown) => {
  const response = await POST(new NextRequest('http://localhost:4200/v1/meetings', {
    method: 'POST', headers: { host: 'localhost:4200', 'content-type': 'application/json', 'x-flujo-owner-action': '1' }, body: JSON.stringify(body),
  }));
  const { id, error } = await response.json() as { id?: string; error?: string };
  return { status: response.status, id, error };
};

beforeEach(async () => {
  process.env.FLUJO_DATA_DIR = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-input-'));
  await ensureWorkspaceDirs(getCurrentWorkspace());
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  jest.spyOn(flowService, 'getFlow').mockImplementation(async (id: string) => (id === 'gone' ? null : {
    id, name: id, nodes: id === 'empty' ? [] : [{ id: `${id}-start`, type: 'start', data: { type: 'start' } }], edges: [],
  }) as never);
});

afterEach(() => jest.restoreAllMocks());

it.each<[string, unknown]>([
  ['title is required', { ...whole, title: undefined }],
  ['openingPrompt is required', { ...whole, openingPrompt: undefined }],
  ['openingPrompt is required', { ...whole, openingPrompt: '  ' }],
  ['participants must be an array', { ...whole, participants: undefined }],
  ['A meeting requires at least 2 participants', { ...whole, participants: [ada] }],
  ['participants[1] must be an object', { ...whole, participants: [ada, null] }],
  ['participants[1].name is required', { ...whole, participants: [ada, { flowId: 'flow-ben' }] }],
  ['participants[1] must target exactly one', { ...whole, participants: [ada, { name: 'Ben' }] }],
  ['participants[1].flowId must be text', { ...whole, participants: [ada, { name: 'Ben', flowId: 5 }] }],
  ['participants[1].personaId must be text', { ...whole, participants: [ada, { ...ben, personaId: ['ben'] }] }],
  ['participants[1].modelId must be text', { ...whole, participants: [ada, { ...ben, modelId: 5 }] }],
  ['participants[1].modelId must be text', { ...whole, participants: [ada, { ...ben, modelId: {} }] }],
  ['participants[1].role must be "participant" or "moderator"', { ...whole, participants: [ada, { ...ben, role: 'boss' }] }],
  ['participants[1].personaId is unsafe', { ...whole, participants: [ada, { name: 'Ben', personaId: '../ben' }] }],
  ['participants[1].fleet.machineId is required', { ...whole, participants: [ada, { name: 'Ben', fleet: { target: 'm', targetKind: 'model' } }] }],
  ['participants[1].a2a.peerId is required', { ...whole, participants: [ada, { name: 'Ben', a2a: {} }] }],
  ['Participant flow gone was not found.', { ...whole, participants: [ada, { ...ben, flowId: 'gone' }] }],
  ['Participant flow empty has no Start node.', { ...whole, participants: [ada, { ...ben, flowId: 'empty' }] }],
  ['Participant model nobody was not found.', { ...whole, participants: [ada, { name: 'Ben', modelId: 'nobody' }] }],
  ['This outside agent is no longer connected', { ...whole, participants: [ada, { name: 'Ben', a2a: { peerId: 'nobody' } }] }],
  ['Participant Persona nobody was not found.', { ...whole, participants: [ada, { name: 'Ben', personaId: 'nobody' }] }],
  ['meeting id is unsafe', { ...whole, id: '../here' }],
  ['mode must be "meeting" or "consult"', { ...whole, mode: 'party' }],
  ['origin.conversationId is required', { ...whole, origin: {} }],
  ['teamIds must be an array', { ...whole, teamIds: 'team' }],
  ['openingMedia must be an array', { ...whole, openingMedia: 'picture' }],
  ['openingMedia[0].type must be "image" or', { ...whole, openingMedia: [{}] }],
  ['openingMedia[0] needs data, url or resourceUri', { ...whole, openingMedia: [{ type: 'image' }] }],
  ['openingFiles[0] must be an object', { ...whole, openingFiles: ['file'] }],
  ['openingFiles[0].id is required', { ...whole, openingFiles: [{}] }],
  ['openingFiles[1].name is required', { ...whole, openingFiles: [{ id: 'a', name: 'a.txt' }, { id: 'b' }] }],
  ['policy must be an object', { ...whole, policy: 'fast' }],
  ['policy.maxRounds must be a whole number of at least 1', { ...whole, policy: { maxRounds: 0 } }],
  ['policy.errorStrategy must be "collect-all" or "fail-fast"', { ...whole, policy: { errorStrategy: 'retry' } }],
  ['The request body must be a JSON object.', []],
])('answers "%s" with 400', async (reason, body) => {
  const answer = await start(body);
  expect(answer).toEqual({ status: 400, error: expect.stringContaining(reason) });
  expect(await listMeetings()).toEqual([]);
});

it('says what is wrong with the flow of an agent with memory', async () => {
  jest.restoreAllMocks();
  const { persona: dora } = await createPersonaFromRole({ name: 'Dora', idempotencyKey: 'dora' });
  const { persona } = await createPersonaFromRole({ name: 'Cleo', idempotencyKey: 'cleo' });
  const flow = (await flowService.getFlow(authoredCoreFlowRef(persona)!))!;
  const helper: FlowNode = { id: 'sub', type: 'subflow', position: { x: 9, y: 0 }, data: { label: 'Helper', type: 'subflow', properties: {} } };
  expect(await flowService.saveFlow({ ...flow, nodes: [...flow.nodes, helper] })).toMatchObject({ success: true });
  expect(await start({ ...whole, participants: [{ name: 'Dora', personaId: dora.id }, { name: 'Cleo', personaId: persona.id }] }))
    .toEqual({ status: 400, error: expect.stringContaining('Cleo: Subflow sub has no configured child Flow.') });
});

it('says that a meeting with this id is there already', async () => {
  expect(await start({ ...whole, id: 'mine' })).toMatchObject({ status: 201, id: 'mine' });
  expect(await start({ ...whole, id: 'mine' })).toEqual({ status: 409, error: 'Meeting already exists: mine' });
});

it.each(['ENOSPC: no space left on device, write', 'EINVAL: invalid argument, open'])('does not blame the caller for "%s"', async (reason) => {
  jest.spyOn(meetingEventBus, 'emit').mockRejectedValue(new Error(reason));
  expect(await start(whole)).toEqual({ status: 500, error: 'Failed to create meeting.' });
});
