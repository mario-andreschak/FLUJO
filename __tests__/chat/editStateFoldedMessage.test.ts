import { NextRequest } from 'next/server';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ContextBudget } from '@/backend/execution/flow/context/budget';
import type { ContextCheckpoints } from '@/backend/execution/flow/context/checkpoint';
import { buildTurnContext } from '@/backend/execution/flow/context/turnContext';

jest.mock('@/app/api/_workspace', () => ({
  withWorkspaceRoute: <T,>(handler: T) => handler,
}));

jest.mock('@/utils/encryption/lockGate', () => ({
  assertUnlocked: jest.fn(async () => null),
}));

jest.mock('@/utils/http/localRequest', () => ({
  assertLocalRequest: jest.fn(() => null),
}));

let state: { conversationId: string; status: string; messages: FlujoChatMessage[]; contextCheckpoints?: ContextCheckpoints };
jest.mock('@/backend/execution/flow/loadConversationState', () => ({
  loadConversationState: jest.fn(async () => state),
}));

const persisted: Array<typeof state> = [];
jest.mock('@/backend/execution/flow/persistConversationState', () => ({
  persistConversationState: jest.fn(async (_key: string, saved: typeof state) => {
    persisted.push(structuredClone(saved));
  }),
}));

jest.mock('@/backend/execution/flow/conversationLog', () => ({
  appendRawForState: jest.fn(async () => undefined),
  warmConversationSequence: jest.fn(async () => undefined),
}));

jest.mock('@/backend/execution/flow/FlowExecutor', () => ({
  FlowExecutor: { conversationStates: new Map() },
}));

import { PATCH as editState } from '@/app/v1/chat/conversations/[conversationId]/edit-state/route';

const RULE = 'Never push to main without a pull request.';
const EDITED = 'You may push to main once the tests pass.';
const SCOPE = 'agent:full-history';

let sequence = 0;
const message = (role: 'user' | 'assistant' | 'system', content: string): FlujoChatMessage =>
  ({ id: `${role}-${++sequence}`, role, content, timestamp: 1_700_000_000_000 + sequence } as FlujoChatMessage);

function chat(): FlujoChatMessage[] {
  const messages = [message('system', 'You are a careful agent.'), message('user', RULE), message('assistant', 'Understood.')];
  for (let index = 0; index < 40; index++) {
    messages.push(message('user', `Task ${index}: check module ${index}`), message('assistant', `Module ${index} is fine. `.padEnd(1_500, '.')));
  }
  return messages;
}

const budget: ContextBudget = { limits: [{ name: 'model-window', limit: 60_000, measure: messages => JSON.stringify(messages).length }] };

async function edit(messageId: string, content: string) {
  const response = await editState(new NextRequest('http://localhost:4200/v1/chat/conversations/c1/edit-state', {
    method: 'PATCH',
    headers: { host: 'localhost:4200', 'content-type': 'application/json' },
    body: JSON.stringify({ messageId, content }),
  }), { params: Promise.resolve({ conversationId: 'c1' }) });
  expect(response.status).toBe(200);
  return persisted.at(-1)!;
}

describe('editing a message of a paused chat', () => {
  beforeEach(async () => {
    sequence = 0;
    persisted.length = 0;
    const messages = chat();
    const folded = await buildTurnContext({ messages, budget });
    expect(folded.rolled).toBe(true);
    expect(JSON.stringify(folded.wire)).toContain(RULE);
    state = { conversationId: 'c1', status: 'paused_debug', messages, contextCheckpoints: { [SCOPE]: folded.checkpoint! } };
  });

  it('folds again from the edited text, so the next request no longer sends the old one', async () => {
    const saved = await edit(state.messages[1].id, EDITED);

    expect(saved.contextCheckpoints?.[SCOPE]).toBeUndefined();
    const next = await buildTurnContext({ messages: saved.messages, budget, previous: saved.contextCheckpoints?.[SCOPE] });
    const sent = JSON.stringify(next.wire);
    expect(sent).not.toContain(RULE);
    expect(sent).toContain(EDITED);
  });

  it('keeps a checkpoint that does not fold the edited message', async () => {
    const checkpoint = state.contextCheckpoints![SCOPE];
    const last = state.messages.at(-1)!;
    expect(last.id).not.toBe(checkpoint.boundaryId);

    const saved = await edit(last.id, 'Module 39 needs another look.');

    expect(saved.contextCheckpoints?.[SCOPE]).toEqual(checkpoint);
  });
});
