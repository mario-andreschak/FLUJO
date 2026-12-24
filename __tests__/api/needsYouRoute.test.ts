import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null }));
jest.mock('@/utils/http/localRequest', () => ({ assertLocalRequest: () => null }));
const respondToConversation = jest.fn(async (request: Request, _context?: unknown) => Response.json(await request.clone().json()));
const answerHumanTask = jest.fn(async (request: Request, _context?: unknown) => Response.json(await request.clone().json()));
jest.mock('@/app/v1/chat/conversations/[conversationId]/respond/route', () => ({
  POST: (request: Request, context: unknown) => respondToConversation(request, context),
}));
jest.mock('@/app/api/human-tasks/[requestId]/route', () => ({
  POST: (request: Request, context: unknown) => answerHumanTask(request, context),
}));

import { GET } from '@/app/api/needs-you/route';
import { POST } from '@/app/api/needs-you/[matterId]/route';
import { saveItem } from '@/utils/storage/backend';
import type { StorageKey } from '@/shared/types/storage';
import type { SharedState } from '@/backend/execution/flow/types';

describe('GET /api/needs-you', () => {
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

  const postMatter = (matterId: string, body: unknown) => POST(new Request(`http://localhost/api/needs-you/${matterId}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }) as never, { params: Promise.resolve({ matterId }) });

  it('lists durable questions, forms, approvals, and Human steps oldest first after a restart', async () => {
    const state = {
      conversationId: 'chat-1',
      title: 'Plan launch',
      status: 'waiting',
      messages: [],
      pendingInputs: [
        {
          id: 'question-1', kind: 'question', toolCallId: 'call-question', askedAt: 30,
          askedBy: { kind: 'model' }, text: 'Which day?',
          questions: [{ prompt: 'Which day?', options: ['Monday'], custom: false }],
        },
        {
          id: 'form-1', kind: 'form', toolCallId: 'call-form', askedAt: 20,
          askedBy: { kind: 'automation' }, text: 'Contact details', mode: 'form',
          requestedSchema: { type: 'object', properties: { email: { type: 'string' } } },
        },
        {
          id: 'approval-1', kind: 'approval', toolCallId: 'call-approval', askedAt: 10,
          askedBy: { kind: 'helper', conversationId: 'helper-1', helperId: 'node-2' }, text: 'send_email',
          toolCall: { id: 'call-approval', type: 'function', function: { name: 'send_email', arguments: '{}' } },
        },
      ],
      humanTask: {
        requestId: 'task-1', toolCallId: 'call-task', nodeId: 'review', mode: 'approval',
        title: 'Check the email', prompt: 'Send this?', digest: 'sha256:test',
        createdAt: '1970-01-01T00:00:00.005Z', expiresAt: '1970-01-01T00:05:00.000Z',
      },
    } as unknown as SharedState;
    await saveItem('conversations/chat-1' as StorageKey, state);

    const response = await GET(new Request('http://localhost/api/needs-you') as never);
    const body = await response.json() as { matters: Array<Record<string, unknown>> };

    expect(response.status).toBe(200);
    expect(body.matters.map(matter => matter.id)).toEqual(['task-1', 'approval-1', 'form-1', 'question-1']);
    expect(body.matters).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'question-1', kind: 'question', source: 'chat', chat: 'chat-1', actions: ['answer', 'decline'] }),
      expect.objectContaining({ id: 'form-1', kind: 'form', source: 'automation', schema: state.pendingInputs?.[1].kind === 'form' ? state.pendingInputs[1].requestedSchema : undefined }),
      expect.objectContaining({ id: 'approval-1', kind: 'approval', helper: 'helper-1', actions: ['approve', 'reject'] }),
      expect.objectContaining({ id: 'task-1', kind: 'task', text: 'Send this?' }),
    ]));
  });

  it('answers every pending-input kind through the conversation that owns it', async () => {
    const state = {
      conversationId: 'chat-answer',
      status: 'waiting',
      messages: [],
      pendingInputs: [
        { id: 'question-answer', kind: 'question', toolCallId: 'call-q', askedAt: 1,
          askedBy: { kind: 'model' }, text: 'Pick', questions: [{ prompt: 'Pick', options: ['A'], custom: false }] },
        { id: 'form-answer', kind: 'form', toolCallId: 'call-f', askedAt: 2,
          askedBy: { kind: 'model' }, text: 'Details', mode: 'form', requestedSchema: { type: 'object' } },
        { id: 'approval-answer', kind: 'approval', toolCallId: 'call-a', askedAt: 3,
          askedBy: { kind: 'model' }, text: 'write',
          toolCall: { id: 'call-a', type: 'function', function: { name: 'write', arguments: '{}' } } },
      ],
    } as unknown as SharedState;
    await saveItem('conversations/chat-answer' as StorageKey, state);

    expect((await postMatter('question-answer', { action: 'answer', answers: [['A']] })).status).toBe(200);
    expect((await postMatter('form-answer', { action: 'submit', content: { name: 'Ada' } })).status).toBe(200);
    expect((await postMatter('approval-answer', { action: 'approve' })).status).toBe(200);

    const forwarded = await Promise.all(respondToConversation.mock.calls.map(async ([request]) => request.clone().json()));
    expect(forwarded).toEqual([
      { action: 'question-answer', questionId: 'question-answer', answers: [['A']] },
      { action: 'elicitation-submit', elicitationId: 'form-answer', content: { name: 'Ada' } },
      { action: 'approve', toolCallId: 'approval-answer' },
    ]);
    expect(respondToConversation.mock.calls.map(([request]) => new URL(request.url).pathname))
      .toEqual(Array(3).fill('/v1/chat/conversations/chat-answer/respond'));
  });

  it('answers a Human step through the same matter endpoint', async () => {
    const state = {
      conversationId: 'chat-task', status: 'waiting', messages: [],
      humanTask: { requestId: 'task-answer', toolCallId: 'call-task', nodeId: 'review', mode: 'approval',
        title: 'Review', prompt: 'Send?', digest: 'sha256:test', createdAt: new Date(0).toISOString() },
    } as unknown as SharedState;
    await saveItem('conversations/chat-task' as StorageKey, state);

    expect((await postMatter('task-answer', {
      action: 'approve', digest: 'sha256:test', idempotencyKey: 'first',
    })).status).toBe(200);
    const [request] = answerHumanTask.mock.calls[0];
    expect(new URL(request.url).pathname).toBe('/api/human-tasks/task-answer');
    expect(await request.clone().json()).toEqual({
      action: 'approve', digest: 'sha256:test', idempotencyKey: 'first', conversationId: 'chat-task',
    });
  });

  it('does not accept a matter that ended before the answer arrived', async () => {
    expect((await postMatter('gone', { action: 'approve' })).status).toBe(404);
    expect(respondToConversation).not.toHaveBeenCalled();
    expect(answerHumanTask).not.toHaveBeenCalled();
  });
});
