import { NextRequest } from 'next/server';
import type { ConversationSummary } from '@/shared/types/conversationSummary';

const mockDelete = jest.fn();
const mockSnapshot = jest.fn();
const mockMarks = jest.fn();
const mockDeleted = jest.fn();
const mockRestore = jest.fn();
const mockUnmarkDeleted = jest.fn();

jest.mock('@/app/api/_workspace', () => ({
  withWorkspaceRoute: (handler: unknown) => handler,
}));
jest.mock('@/utils/encryption/lockGate', () => ({
  assertUnlocked: jest.fn(async () => undefined),
}));
jest.mock('@/utils/http/localRequest', () => ({
  assertLocalRequest: jest.fn(() => null),
}));
jest.mock('@/app/v1/chat/conversations/route', () => ({
  DELETE: (request: Request) => mockDelete(request),
}));
jest.mock('@/backend/execution/flow/conversationIndex', () => ({
  getConversationIndexSnapshot: () => mockSnapshot(),
}));
jest.mock('@/backend/execution/flow/conversationMarks', () => ({
  loadConversationMarks: () => mockMarks(),
}));
jest.mock('@/backend/execution/flow/conversationTrash', () => ({
  listDeletedConversationSummaries: () => mockDeleted(),
  restoreConversationFromTrash: (...args: unknown[]) => mockRestore(...args),
}));
jest.mock('@/backend/execution/flow/cancellation', () => ({
  unmarkConversationDeleted: (...args: unknown[]) => mockUnmarkDeleted(...args),
}));

import { POST } from '@/app/v1/chat/conversations/delete/route';
import { GET } from '@/app/v1/chat/conversations/list/route';
import { POST as RESTORE } from '@/app/v1/chat/conversations/restore/route';

const summary = (id: string, overrides: Partial<ConversationSummary> = {}): ConversationSummary => ({
  id,
  title: id,
  flowId: null,
  status: 'completed',
  createdAt: 1,
  updatedAt: 2,
  ...overrides,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockDelete.mockImplementation(async (request: Request) =>
    Response.json({ received: await request.json() }));
  mockMarks.mockResolvedValue({});
  mockDeleted.mockResolvedValue([]);
  mockRestore.mockResolvedValue({ id: 'deleted', restored: true, restoredIds: ['deleted'] });
});

it('lists deleted chats from trash without putting them back in the active index', async () => {
  mockSnapshot.mockResolvedValue({ version: 8, summaries: [summary('active')] });
  mockDeleted.mockResolvedValue([summary('deleted', { deletedAt: 12 })]);

  const response = await GET(new NextRequest(
    'http://localhost:4200/v1/chat/conversations/list?view=deleted',
  ));

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(expect.objectContaining({
    version: 8,
    total: 1,
    rows: [expect.objectContaining({ id: 'deleted', deletedAt: 12 })],
  }));
});

it('restores one deleted chat through the undo endpoint', async () => {
  const response = await RESTORE(new NextRequest('http://localhost:4200/v1/chat/conversations/restore', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'deleted' }),
  }));

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ id: 'deleted', restored: true });
  expect(mockRestore).toHaveBeenCalledWith('deleted');
  expect(mockUnmarkDeleted).toHaveBeenCalledWith('deleted');
});

it('passes an explicit id selection to the bulk deletion route', async () => {
  const response = await POST(new NextRequest('http://localhost:4200/v1/chat/conversations/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids: ['one', 'two'] }),
  }));

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ received: { ids: ['one', 'two'] } });
});

it('expands a list filter to matching roots and all of their helpers', async () => {
  mockSnapshot.mockResolvedValue({
    version: 4,
    summaries: [
      summary('archived'),
      summary('helper', {
        parentConversationId: 'archived',
        rootConversationId: 'archived',
        status: 'running',
      }),
      summary('active'),
    ],
  });
  mockMarks.mockResolvedValue({
    archived: { archivedAt: 10 },
  });

  const response = await POST(new NextRequest('http://localhost:4200/v1/chat/conversations/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filter: { view: 'archived' } }),
  }));

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    received: { ids: ['archived', 'helper'] },
  });
});
