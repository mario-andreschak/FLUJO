/**
 * POST /v1/chat/conversations/[conversationId]/compact (#1225).
 * The route only records the person's request (with the usual unlock and
 * local-request checks) and previews what the fold will summarize and keep.
 */
import { promises as fs } from 'node:fs';
import type { SharedState } from '@/backend/execution/flow/types';
import { makeLocalRequest } from '../utils/localRequest';

const assertUnlockedMock = jest.fn(async () => undefined as unknown);
jest.mock('@/utils/encryption/lockGate', () => ({
  assertUnlocked: (...a: unknown[]) => assertUnlockedMock(...(a as [])),
}));
jest.mock('@/backend/execution/flow/conversationContextInfo', () => ({
  buildContextInfo: jest.fn(async () => ({ contextWindow: 128_000 })),
}));

import { POST } from '@/app/v1/chat/conversations/[conversationId]/compact/route';
import { loadConversationFile, saveConversationFile } from '@/backend/execution/flow/conversationFiles';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';

const conversationStates = getConversationStates();
const ID = 'conv-compact-1';

const messages: SharedState['messages'] = [
  { id: 'u1', role: 'user', content: 'Never publish drafts.', timestamp: 1 },
  { id: 'a1', role: 'assistant', content: 'old answer '.repeat(30_000), timestamp: 2 },
  { id: 'a2', role: 'assistant', content: 'recent answer '.repeat(10_000), timestamp: 3 },
  { id: 'u2', role: 'user', content: 'Continue.', timestamp: 4 },
];

const state = (overrides: Partial<SharedState> = {}): SharedState => ({
  trackingInfo: { executionId: 'e1', startTime: 1, nodeExecutionTracker: [] },
  messages, flowId: 'flow-1', conversationId: ID, status: 'completed', title: 'T', createdAt: 1, updatedAt: 1,
  ...overrides,
} as unknown as SharedState);

const saved = () => loadConversationFile<SharedState | undefined>(ID, undefined);

const compact = (conversationId = ID) =>
  POST(makeLocalRequest() as never, { params: Promise.resolve({ conversationId }) });

beforeEach(async () => {
  conversationStates.clear();
  assertUnlockedMock.mockReset().mockResolvedValue(undefined);
  await saveConversationFile(ID, state());
});

describe('POST /v1/chat/conversations/:id/compact', () => {
  it('records the request on an idle chat and previews what stays', async () => {
    const response = await compact();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      status: 'requested',
      running: false,
      preview: { summarizedMessages: 3, keptRecentMessages: 1, standingInstructions: 1 },
    });
    expect(await saved()).toMatchObject({ compactionRequest: { requestedAt: expect.any(Number) }, messages });
  });

  it('notes the request in the chat in memory, and does not read its messages again', async () => {
    await compact();
    const cached = conversationStates.get(ID)!;
    delete cached.compactionRequest;
    const opened = jest.spyOn(fs, 'open');
    const read = jest.spyOn(fs, 'readFile');
    await compact();
    const files = [...opened.mock.calls, ...read.mock.calls].map(([file]) => String(file));
    [opened, read].forEach(spy => spy.mockRestore());
    expect(files.filter(file => file.includes('conversation-messages') && !file.includes('.tmp.'))).toEqual([]);
    expect(cached.compactionRequest).toEqual({ requestedAt: expect.any(Number) });
    expect(await saved()).toMatchObject({ compactionRequest: cached.compactionRequest });
  });

  it('hands the request to a running reply without waiting for it to finish, and saves it in case that one asks its AI nothing more', async () => {
    const live = state({ status: 'running' });
    conversationStates.set(ID, live);
    let release!: () => void;
    const running = withConversationExecutionLock(ID, () => new Promise<void>(resolve => { release = resolve; }));
    const response = await compact();
    expect(await response.json()).toMatchObject({ status: 'requested', running: true });
    expect(live.compactionRequest).toEqual({ requestedAt: expect.any(Number) });
    expect(await saved()).toMatchObject({ compactionRequest: live.compactionRequest });
    release();
    await running;
  });

  it('leaves Persona chats, archives and protected chats to their owners', async () => {
    for (const [overrides, reason] of [
      [{ personaTargetId: 'persona_1' }, 'persona_owned'],
      [{ personaArchived: true }, 'read_only'],
      [{ executionExtensionOwned: true }, 'protected'],
    ] as const) {
      conversationStates.set(ID, state(overrides as Partial<SharedState>));
      const response = await compact();
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ reason });
    }
    expect(await saved()).not.toHaveProperty('compactionRequest');
  });

  it('keeps the usual unlock check, rejects unsafe ids and unknown chats', async () => {
    assertUnlockedMock.mockResolvedValueOnce(new Response('locked', { status: 423 }));
    expect((await compact()).status).toBe(423);
    expect((await compact('../secrets')).status).toBe(400);
    expect((await compact('missing-chat')).status).toBe(404);
  });
});
