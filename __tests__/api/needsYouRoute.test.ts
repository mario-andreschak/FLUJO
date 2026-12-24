import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null }));
jest.mock('@/utils/http/localRequest', () => ({ ...jest.requireActual('@/utils/http/localRequest'), assertLocalRequest: () => null }));
const mockAnswerInput = jest.fn();
jest.mock('@/backend/services/pendingInputs/answerPendingInput', () => ({ answerPendingInput: (...args: unknown[]) => mockAnswerInput(...args) }));
const mockAnswerTask = jest.fn();
jest.mock('@/backend/services/humanTasks/answerHumanTask', () => ({
  answerHumanTask: (...args: unknown[]) => mockAnswerTask(...args), continueAnsweredHumanTask: jest.fn(),
}));

import { GET } from '@/app/api/needs-you/route';
import { POST } from '@/app/api/needs-you/[id]/route';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import type { StorageKey } from '@/shared/types/storage';
import type { SharedState } from '@/backend/execution/flow/types';

let dataDir: string;
let previousDataDir: string | undefined;

beforeEach(async () => {
  jest.clearAllMocks();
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
const matters = async () => {
  const response = await GET(new Request('http://localhost/api/needs-you') as never);
  expect(response.status).toBe(200);
  return (await response.json() as { matters: Array<Record<string, unknown>> }).matters;
};
const post = async (id: string, body: unknown) => {
  const response = await POST(new Request(`http://localhost/api/needs-you/${encodeURIComponent(id)}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }) as never, { params: Promise.resolve({ id }) });
  return { status: response.status, body: await response.json() };
};
const asked = { askedBy: { kind: 'model' } };
const question = { ...asked, id: 'question-1', kind: 'question', toolCallId: 'call-question', askedAt: 30, text: 'Which day?',
  questions: [{ prompt: 'Which day?', options: ['Monday'], custom: false }] };
const form = { ...asked, id: 'form-1', kind: 'form', toolCallId: 'call-form', askedAt: 20, text: 'Contact details', mode: 'form', serverName: 'crm',
  requestedSchema: { type: 'object', properties: { email: { type: 'string' } } } };
const approval = { ...asked, id: 'call-approval', kind: 'approval', toolCallId: 'call-approval', askedAt: 10, text: 'send_email', toolCall: call('call-approval', 'send_email') };

describe('GET /api/needs-you', () => {
  it('lists what every chat, helper and automation asks, oldest first, each matter once', async () => {
    await save('chat-1', { status: 'running', pendingInputs: [question, { ...form, helper: { conversationId: 'helper-1', askedIn: 'helper-1' } }] });
    await save('helper-1', { status: 'running', source: 'subflow', parentRunId: 'chat-1', parentConversationId: 'chat-1', rootConversationId: 'chat-1', pendingInputs: [form] });
    await save('nightly', { status: 'awaiting_tool_approval', plannedExecutionId: 'plan', pendingInputs: [approval] });
    await save('paused', { status: 'awaiting_tool_approval', updatedAt: 40, pendingToolCalls: [call('call-write', 'write_file')] });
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
    expect(await matters()).toEqual(listed);
  });
});

describe('POST /api/needs-you/{id}', () => {
  const positions = { list: expect.any(Number), matters: expect.any(Number) };
  beforeEach(() => save('chat-1', { status: 'awaiting_tool_approval', pendingInputs: [question, form, approval], pendingToolCalls: [approval.toolCall] }));

  it.each([
    ['question-1', { action: 'answer', answers: [['Monday']] }, { kind: 'question', resolution: { action: 'answer', answers: [['Monday']] } }],
    ['question-1', { action: 'decline' }, { kind: 'question', resolution: { action: 'decline' } }],
    ['form-1', { action: 'submit', content: { email: 'a@b.c' } }, { kind: 'form', result: { action: 'accept', content: { email: 'a@b.c' } } }],
    ['form-1', { action: 'decline' }, { kind: 'form', result: { action: 'decline' } }],
    ['call-approval', { action: 'approve' }, { kind: 'approval', approved: true }],
    ['call-approval', { action: 'reject' }, { kind: 'approval', approved: false }],
  ])('gives the answer to %s %j to its chat and replies with the answer that counts', async (input, body, given) => {
    mockAnswerInput.mockResolvedValue({ outcome: 'answered', conversationId: 'chat-1', answer: { action: 'first', value: 'kept', answeredAt: 7 } });
    expect(await post(`chat-1~${input}`, body)).toEqual({ status: 200, body: { at: positions, answer: { action: 'first' } } });
    expect(mockAnswerInput).toHaveBeenCalledWith('chat-1', input, given);
  });

  it('answers a Human step', async () => {
    await save('step', { status: 'awaiting_tool_approval', humanTask: { requestId: 'task-1', toolCallId: 't', mode: 'form', title: '', prompt: '', digest: 'd', createdAt: '' } });
    mockAnswerTask.mockResolvedValue({ kind: 'saved', receipt: { decidedAt: '1970-01-01T00:00:00.009Z', outcome: 'accepted' } });
    expect(await post('step~task-1', { action: 'submit', digest: 'd', value: { ok: true } })).toEqual({ status: 200, body: { at: positions, answer: { action: 'accepted' } } });
    expect(mockAnswerTask).toHaveBeenCalledWith(expect.objectContaining({ requestId: 'task-1', conversationId: 'step', accept: true, answer: { digest: 'd', value: { ok: true } } }));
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
