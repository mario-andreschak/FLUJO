import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null }));
const mockAnswerInput = jest.fn();
jest.mock('@/backend/services/pendingInputs/answerPendingInput', () => ({ answerPendingInput: (...args: unknown[]) => mockAnswerInput(...args) }));
const mockAnswerTask = jest.fn();
jest.mock('@/backend/services/humanTasks/answerHumanTask', () => ({
  answerHumanTask: (...args: unknown[]) => mockAnswerTask(...args), continueAnsweredHumanTask: jest.fn(),
}));

jest.mock('@/backend/services/fleet/shownServerName', () => ({ shownAppNames: async () => new Map([['files', 'Shop files']]) }));

import { GET } from '@/app/api/needs-you/route';
import { POST } from '@/app/api/needs-you/[id]/route';
import { conversationStateFile } from '@/backend/execution/flow/conversationFiles';
import { renameAgentInConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import type { PendingInput } from '@/backend/execution/flow/pendingInputs';
import { runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { getThisMachine } from '@/backend/services/fleet/identity';
import { mutateLinks } from '@/backend/services/fleet/linkStore';
import { followMatters } from '@/backend/services/pendingInputs/matterNews';
import type { StorageKey } from '@/shared/types/storage';
import { runWithWorkspace } from '@/utils/workspace';
import type { SharedState } from '@/backend/execution/flow/types';
import type { MattersAnswer } from '@/shared/types/chatPage';
import { installOwnerFixture } from '../utils/ownerFixture';

let dataDir: string;
let previousDataDir: string | undefined;
let headers: Record<string, string>;

beforeEach(async () => {
  jest.clearAllMocks();
  headers = { host: 'localhost' };
  previousDataDir = process.env.FLUJO_DATA_DIR;
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-needs-you-'));
  process.env.FLUJO_DATA_DIR = dataDir;
  await fs.mkdir(path.join(dataDir, 'workspaces', 'default-workspace', 'db'), { recursive: true });
});

afterEach(async () => {
  if (previousDataDir === undefined) delete process.env.FLUJO_DATA_DIR;
  else process.env.FLUJO_DATA_DIR = previousDataDir;
  await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
});

const call = (id: string, name: string) => ({ id, type: 'function', function: { name, arguments: '{"to":"Ada"}' } });
const save = (conversationId: string, state: Record<string, unknown>) => persistConversationState(`conversations/${conversationId}` as StorageKey, {
  conversationId, flowId: 'flow', title: 'Plan launch', messages: [], trackingInfo: { executionId: 'x', startTime: 0, nodeExecutionTracker: [] }, ...state,
} as unknown as SharedState);
const read = async () => {
  const response = await GET(new Request('http://localhost/api/needs-you', { headers }) as never);
  expect(response.status).toBe(200);
  return await response.json() as MattersAnswer;
};
const matters = async () => (await read()).matters;
const reply = (answer: Record<string, unknown>) => ({ status: 200, body: { at: { list: expect.any(Number), matters: expect.any(Number) }, answer } });
const post = async (id: string, body: unknown) => {
  const response = await POST(new Request(`http://localhost/api/needs-you/${encodeURIComponent(id)}`, {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body),
  }) as never, { params: Promise.resolve({ id }) });
  return { status: response.status, body: await response.json() };
};
const asked = { askedBy: { kind: 'model' } };
const question = { ...asked, id: 'question-1', kind: 'question', toolCallId: 'call-question', askedAt: 30, text: 'Which day?',
  questions: [{ prompt: 'Which day?', options: ['Monday'], custom: false }] };
const form = { ...asked, id: 'form-1', kind: 'form', toolCallId: 'call-form', askedAt: 20, text: 'Contact details', mode: 'form', serverName: 'crm',
  requestedSchema: { type: 'object', properties: { email: { type: 'string' } } } };
const always = { app: 'mail', tool: 'send_email', reason: 'appSend', place: { folder: '/home/anna/shop' }, definition: 'now' } as const;
const approval = { ...asked, id: 'call-approval', kind: 'approval', toolCallId: 'call-approval', askedAt: 10, text: 'send_email', toolCall: call('call-approval', 'send_email') };

describe('GET /api/needs-you', () => {
  it('lists what every chat, helper and automation asks, oldest first, each matter once', async () => {
    await save('chat-1', { status: 'running', pendingInputs: [question, { ...form, helper: { conversationId: 'helper-1', askedIn: 'helper-1' } }] });
    await save('helper-1', { status: 'running', source: 'subflow', parentRunId: 'chat-1', parentConversationId: 'chat-1', rootConversationId: 'chat-1', pendingInputs: [form] });
    await save('nightly', { status: 'awaiting_tool_approval', plannedExecutionId: 'plan', pendingInputs: [approval] });
    await save('paused', { status: 'awaiting_tool_approval', updatedAt: 40, pendingToolCalls: [call('call-write', 'mcp_write_file_x1')], toolNameMap: { mcp_write_file_x1: { server: 'files', tool: 'write_file' } } });
    await save('done', { status: 'completed' });
    await save('step', {
      status: 'awaiting_tool_approval', pendingToolCalls: [call('call-task', 'human_decision')],
      humanTask: {
        requestId: 'task-1', toolCallId: 'call-task', nodeId: 'review', mode: 'approval', title: 'Check the email', prompt: 'Send this?',
        digest: 'sha256:test', createdAt: '1970-01-01T00:00:00.005Z',
      },
    });

    const listed = await matters();
    expect(listed.map(({ id, kind, source, chat, helper }) => ({ id, kind, source, chat, helper }))).toEqual([
      { id: 'step~task-1', kind: 'task', source: 'chat', chat: 'step' },
      { id: 'nightly~call-approval', kind: 'approval', source: 'automation', chat: 'nightly' },
      { id: 'helper-1~form-1', kind: 'form', source: 'chat', chat: 'chat-1', helper: 'helper-1' },
      { id: 'chat-1~question-1', kind: 'question', source: 'chat', chat: 'chat-1' },
      { id: 'paused~call-write', kind: 'approval', source: 'chat', chat: 'paused' },
    ]);
    expect(listed[0]).toMatchObject({ text: 'Send this?', actions: ['approve', 'reject'], options: { digest: 'sha256:test' } });
    expect(listed[1]).toMatchObject({ options: { tool: 'send_email', arguments: '{"to":"Ada"}' }, actions: ['approve', 'reject'] });
    expect(listed[2]).toMatchObject({ schema: form.requestedSchema, options: { app: 'crm' }, actions: ['submit', 'decline', 'cancel'], askedAt: 20 });
    expect(listed[3]).toMatchObject({ title: 'Plan launch', text: 'Which day?', options: question.questions, actions: ['answer', 'decline'] });
    expect(listed[4]).toMatchObject({ text: 'write_file', options: { tool: 'write_file', app: 'Shop files' } });
    expect(await matters()).toEqual(listed);
  });
});

it('has what was asked in the same moment in one order everywhere', async () => {
  await save('chat', { status: 'running', pendingInputs: ['z', 'b'].map(id => ({ ...question, id, toolCallId: `call-${id}` })) });
  const inTheList = (await matters()).map(({ id }) => id);
  const inTheChat = (await followMatters({ personas: true, machines: true })).of('chat');
  expect(inTheChat.map(({ id }) => id)).toEqual(inTheList);
});

it('names the chat, also when one of its helpers asks', async () => {
  await save('chat-1', { title: 'Letter', status: 'running' });
  await save('helper-1', { title: 'Review', status: 'running', source: 'subflow', parentConversationId: 'chat-1', rootConversationId: 'chat-1', pendingInputs: [question] });
  expect(await matters()).toEqual([expect.objectContaining({ chat: 'chat-1', title: 'Review', chatTitle: 'Letter' })]);
});

it('lists every workspace for who may use them all, and answers in the one that asks', async () => {
  await fs.mkdir(path.join(dataDir, 'workspaces', 'shop', 'db'), { recursive: true });
  await save('chat-1', { status: 'running', pendingInputs: [question] });
  await runWithWorkspace('shop', () => save('chat-2', { title: 'Prices', status: 'running', pendingInputs: [approval] }));
  const response = await GET(new Request('http://localhost/api/needs-you?machines=none&workspaces=all', { headers }) as never);
  const listed = (await response.json() as MattersAnswer).matters;
  expect(listed.map(({ id, workspace }) => ({ id, workspace }))).toEqual([
    { id: 'chat-1~question-1', workspace: undefined }, { id: 'chat-2~call-approval', workspace: 'shop' },
  ]);
  expect((await matters()).map(({ id }) => id)).toEqual(['chat-1~question-1']);
});

describe('from a phone in the same network', () => {
  const mode = process.env.FLUJO_EXPOSURE_MODE;
  let owner: Awaited<ReturnType<typeof installOwnerFixture>>;
  beforeEach(async () => {
    process.env.FLUJO_EXPOSURE_MODE = 'network';
    owner = await installOwnerFixture();
    headers = { host: '192.168.1.20:4200', ...owner.headers };
    await save('chat-1', { status: 'awaiting_tool_approval', pendingInputs: [question] });
    await save('persona-1', {
      status: 'awaiting_tool_approval', pendingInputs: [{ ...question, id: 'question-2' }],
      personaAttribution: { personaId: 'persona', activityId: 'activity', behaviorRevisionId: 'revision' },
      executionAuthority: { assertCurrent: async () => undefined, commitWhileCurrent: (commit: () => Promise<unknown>) => commit() },
    });
  });
  afterEach(async () => {
    await owner.restore();
    if (mode === undefined) delete process.env.FLUJO_EXPOSURE_MODE;
    else process.env.FLUJO_EXPOSURE_MODE = mode;
  });

  it('shows and answers what the chats ask; what a Persona asks stays at the computer', async () => {
    expect((await matters()).map(({ id }) => id)).toEqual(['chat-1~question-1']);
    mockAnswerInput.mockResolvedValue({ outcome: 'answered', conversationId: 'chat-1', answer: { action: 'decline', answeredAt: 7 } });
    expect(await post('chat-1~question-1', { action: 'decline' })).toEqual(reply({ action: 'decline' }));
    expect((await post('persona-1~question-2', { action: 'decline' })).status).toBe(403);
    expect(mockAnswerInput).toHaveBeenCalledTimes(1);

    process.env.FLUJO_EXPOSURE_MODE = 'localhost';
    headers = { ...headers, host: 'localhost' };
    expect((await matters()).map(({ id }) => id)).toEqual(['chat-1~question-1', 'persona-1~question-2']);
  });

  it('refuses when FLUJO is not open to the network', async () => {
    process.env.FLUJO_EXPOSURE_MODE = 'localhost';
    expect((await GET(new Request('http://localhost/api/needs-you', { headers }) as never)).status).toBe(403);
    expect((await post('chat-1~question-1', { action: 'decline' })).status).toBe(403);
  });
});

it('does not read a chat again that another part of the server has read', async () => {
  await save('waiting', { status: 'awaiting_tool_approval', pendingToolCalls: [call('c1', 'send')] });
  getConversationStates().delete('waiting');
  let route = {} as { GET: typeof GET };
  jest.isolateModules(() => { route = jest.requireActual('@/app/api/needs-you/route'); });
  const opened = jest.spyOn(fs, 'open');
  const answer = await (await route.GET(new Request('http://localhost/api/needs-you', { headers }) as never)).json() as MattersAnswer;
  expect(answer.matters.map(({ chat }) => chat)).toEqual(['waiting']);
  expect(opened.mock.calls.filter(([file]) => String(file).endsWith('waiting.json') && !String(file).includes('summaries'))).toEqual([]);
  opened.mockRestore();
});

it('lists the other chats when one cannot be read', async () => {
  await save('chat-1', { status: 'awaiting_tool_approval', pendingInputs: [question] });
  await save('damaged', { status: 'awaiting_tool_approval', pendingInputs: [form] });
  getConversationStates().delete('damaged');
  renameAgentInConversationIndex('flow', 'Planner');
  await fs.writeFile(conversationStateFile('damaged'), '{"id":');
  expect((await matters()).map(({ id }) => id)).toEqual(['chat-1~question-1']);
});

describe('POST /api/needs-you/{id}', () => {
  beforeEach(() => save('chat-1', { status: 'awaiting_tool_approval', pendingInputs: [question, form, approval], pendingToolCalls: [approval.toolCall] }));

  it.each([
    ['question-1', { action: 'answer', answers: [['Monday']] }, { kind: 'question', resolution: { action: 'answer', answers: [['Monday']] } }],
    ['question-1', { action: 'decline' }, { kind: 'question', resolution: { action: 'decline' } }],
    ['form-1', { action: 'submit', content: { email: 'a@b.c' } }, { kind: 'form', result: { action: 'accept', content: { email: 'a@b.c' } } }],
    ['form-1', { action: 'decline' }, { kind: 'form', result: { action: 'decline' } }],
    ['call-approval', { action: 'approve' }, { kind: 'approval', approved: true }],
    ['call-approval', { action: 'reject' }, { kind: 'approval', approved: false }],
    ['call-approval', { action: 'reject', reason: ' Ask Anna first. ' }, { kind: 'approval', approved: false, said: 'Ask Anna first.' }],
  ])('gives the answer to %s %j to its chat and says that it counts', async (input, body, given) => {
    mockAnswerInput.mockResolvedValue({ outcome: 'answered', conversationId: 'chat-1', answer: { action: given.kind, answeredAt: 7 } });
    expect(await post(`chat-1~${input}`, body)).toEqual(reply(body));
    expect(mockAnswerInput).toHaveBeenCalledWith('chat-1', input, given, true);
  });

  it.each([
    ['question-1', { action: 'answer', answers: [['Tuesday']] }, { action: 'answer', value: [['Monday']] }, { action: 'answer', answers: [['Monday']] }],
    ['question-1', { action: 'answer', answers: [['Tuesday']] }, { action: 'decline' }, { action: 'decline' }],
    ['form-1', { action: 'submit', content: { email: 'x@y.z' } }, { action: 'accept' }, { action: 'submit' }],
    ['form-1', { action: 'decline' }, { action: 'accept' }, { action: 'submit' }],
    ['form-1', { action: 'done' }, { action: 'accept' }, { action: 'done' }],
    ['call-approval', { action: 'approve' }, { action: 'reject' }, { action: 'reject' }],
  ])('gives the earlier answer back when %s gets %j after %j', async (input, body, earlier, counts) => {
    mockAnswerInput.mockResolvedValue({ outcome: 'answered', conversationId: 'chat-1', answer: { ...earlier, answeredAt: 7 }, repeat: true });
    expect(await post(`chat-1~${input}`, body)).toEqual(reply(counts));
  });

  it('allows for good exactly what FLUJO saved with the question, whatever the request says', async () => {
    const asks = { tool: 'send_email', app: 'mail', reason: 'appSend', always };
    await save('mail', { status: 'awaiting_tool_approval', pendingInputs: [{ ...approval, toolCall: { ...approval.toolCall, asks } }] });
    expect((await matters()).find(({ chat }) => chat === 'mail')).toMatchObject({ actions: ['approve', 'always', 'reject'], takesReason: true, options: { tool: 'send_email', app: 'mail', asks } });
    mockAnswerInput.mockResolvedValue({ outcome: 'answered', conversationId: 'mail', answer: { action: 'approve', answeredAt: 7 } });
    expect((await post('mail~call-approval', { action: 'always', always: { ...always, tool: 'delete_all' }, tool: 'delete_all' })).status).toBe(200);
    expect(mockAnswerInput).toHaveBeenCalledWith('mail', 'call-approval', { kind: 'approval', approved: true, always }, true);
  });

  it('allows nothing for good that is asked every time', async () => {
    await save('pay', { status: 'awaiting_tool_approval', pendingInputs: [{ ...approval, toolCall: { ...approval.toolCall, asks: { tool: 'pay', reason: 'appPay' } } }] });
    expect((await matters()).find(({ chat }) => chat === 'pay')).toMatchObject({ actions: ['approve', 'reject'] });
    expect((await post('pay~call-approval', { action: 'always' })).status).toBe(400);
    expect(mockAnswerInput).not.toHaveBeenCalled();
  });

  it('names the machine on which the earlier answer was given, to everybody but that machine', async () => {
    const { card } = await getThisMachine();
    const phone = `m_${'p'.repeat(26)}`;
    await mutateLinks(() => ({ links: [{ machineId: phone, card: { ...card, machineId: phone, name: 'Phone' }, scopesGranted: ['chat'], scopesHeld: [], pairedAt: 'x' }], result: undefined }));
    const twice = async (answeredOn: string | undefined, asks: string | undefined) => {
      mockAnswerInput.mockResolvedValue({ outcome: 'answered', conversationId: 'chat-1', answer: { action: 'decline', answeredAt: 7, answeredOn }, repeat: true });
      return (await runForLinkedMachine(asks, () => post('chat-1~question-1', { action: 'decline' }))).body.by;
    };
    expect(await twice(phone, undefined)).toBe('Phone');
    expect(await twice(undefined, phone)).toBe(card.name);
    expect(await twice(undefined, undefined)).toBeUndefined();
    expect(await twice(phone, phone)).toBeUndefined();
  });

  it('says from which version of the list the answer is in', async () => {
    await save('chat-2', { status: 'awaiting_tool_approval', pendingInputs: [question, form] });
    const before = await read();
    mockAnswerInput.mockImplementation(async () => {
      const chat = (await loadConversationState('chat-2'))!;
      chat.pendingInputs = [form] as PendingInput[];
      await persistConversationState('conversations/chat-2' as StorageKey, chat);
      return { outcome: 'answered', conversationId: 'chat-2' };
    });
    const { body } = await post('chat-2~question-1', { action: 'decline' });
    const after = await read();
    expect(body.at.matters).toBeGreaterThan(before.version);
    expect(after.version).toBeGreaterThanOrEqual(body.at.matters);
    expect(after.matters.filter(({ chat }) => chat === 'chat-2').map(({ id }) => id)).toEqual(['chat-2~form-1']);
  });

  it('answers a Human step', async () => {
    await save('step', { status: 'awaiting_tool_approval', humanTask: { requestId: 'task-1', toolCallId: 't', mode: 'form', title: '', prompt: '', digest: 'd', createdAt: '' } });
    mockAnswerTask.mockResolvedValue({ kind: 'saved', receipt: { decidedAt: '1970-01-01T00:00:00.009Z', outcome: 'accepted' } });
    expect(await post('step~task-1', { action: 'submit', digest: 'd', value: { ok: true } })).toEqual(reply({ action: 'submit', digest: 'd', value: { ok: true } }));
    expect(mockAnswerTask).toHaveBeenCalledWith(expect.objectContaining({ requestId: 'task-1', conversationId: 'step', accept: true, answer: expect.objectContaining({ digest: 'd', value: { ok: true } }) }));
  });

  it('gives the earlier answer of a Human step back when a different one comes', async () => {
    await save('step', { status: 'awaiting_tool_approval', humanTask: { requestId: 'task-1', toolCallId: 't', mode: 'approval', title: '', prompt: '', digest: 'd', createdAt: '' } });
    mockAnswerTask.mockResolvedValue({ kind: 'refused', status: 409, error: 'This step already has a different answer.', earlier: { requestId: 'task-1', decisionId: '1', outcome: 'rejected', decidedAt: '' } });
    expect(await post('step~task-1', { action: 'approve', digest: 'd' })).toEqual(reply({ action: 'reject' }));
  });

  it.each([
    ['chat-1~question-1', { action: 'approve' }, 400],
    ['chat-1~question-1', { action: 'answer', answers: 'Monday' }, 400],
    ['chat-1~form-1', { action: 'submit' }, 400],
    ['gone~input', { action: 'approve' }, 404],
    ['nonsense', { action: 'approve' }, 404],
  ])('refuses what does not fit: %s %j', async (id, body, status) => {
    mockAnswerInput.mockResolvedValue({ outcome: 'not_waiting' });
    expect((await post(id, body)).status).toBe(status);
  });
});
