import { NextRequest, NextResponse } from 'next/server';
import type { SharedState } from '@/backend/execution/flow/types';
import { loadConversationMetadataReadOnly } from '@/backend/execution/flow/loadConversationState';
import { readModelTurnMedia, readModelTurnSnapshotResponse } from '@/backend/execution/flow/modelTurnArchive';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { GET as timelineGet } from '@/app/v1/chat/conversations/[conversationId]/model-turns/route';
import { foldConversationLog } from '@/backend/execution/flow/conversationLog';
import { getConversationLogReadAdmission, withConversationLogReadAdmission } from '@/backend/execution/flow/conversationLogReadAdmission';
import { GET as snapshotGet } from '@/app/v1/chat/conversations/[conversationId]/model-turns/[dispatchId]/route';
import { GET as mediaGet } from '@/app/v1/chat/conversations/[conversationId]/model-turns/[dispatchId]/media/[mediaId]/route';

jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));
jest.mock('@/backend/execution/flow/conversationLog', () => ({ flushConversationLog: jest.fn(), foldConversationLog: jest.fn() }));
jest.mock('@/backend/execution/flow/loadConversationState', () => ({ loadConversationMetadataReadOnly: jest.fn() }));
jest.mock('@/backend/execution/flow/modelTurnArchive', () => ({ readModelTurnSnapshotResponse: jest.fn(), readModelTurnMedia: jest.fn() }));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn() }));
jest.mock('@/utils/http/localRequest', () => ({ assertLocalRequest: jest.fn() }));

describe('model-turn archive responses', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    jest.mocked(assertUnlocked).mockResolvedValue(null);
    jest.mocked(assertLocalRequest).mockReturnValue(null);
    jest.mocked(loadConversationMetadataReadOnly).mockResolvedValue({ conversationId: 'conversation' } as SharedState);
  });

  const invoke = (route: 'snapshot' | 'media') => {
    const request = new NextRequest('http://localhost/v1/chat/conversations/conversation/model-turns/dispatch');
    const context = { params: Promise.resolve({ conversationId: 'conversation', dispatchId: 'dispatch', mediaId: 'media' }) };
    return route === 'snapshot' ? snapshotGet(request, context) : mediaGet(request, context);
  };

  const reader = (route: 'snapshot' | 'media') => route === 'snapshot'
    ? jest.mocked(readModelTurnSnapshotResponse) : jest.mocked(readModelTurnMedia);

  it.each(['snapshot', 'media'] as const)('keeps original storage failures distinct on %s', async route => {
    const error = Object.assign(new Error('unavailable'), { code: 'EACCES' });
    reader(route).mockRejectedValueOnce(error);
    await expect(invoke(route)).rejects.toBe(error);
  });

  it.each(['snapshot', 'media'] as const)('preserves missing-record 404 on %s', async route => {
    reader(route).mockResolvedValueOnce(undefined);
    expect((await invoke(route)).status).toBe(404);
  });

  it.each([
    ['image/svg+xml', undefined, 'attachment; filename="media"', 'sandbox'],
    ['image/png', 'chart.png', 'inline; filename="chart.png"', null],
  ])('sends archived %s so that a tab never runs its scripts', async (mimeType, filename, disposition, policy) => {
    reader('media').mockResolvedValueOnce({ bytes: new Blob(['x']).stream(), byteLength: 1, descriptor: { mimeType, filename } } as never);
    const response = await invoke('media');
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Disposition')).toBe(disposition);
    expect(response.headers.get('Content-Security-Policy')).toBe(policy);
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Content-Length')).toBe('1');
    expect(await response.text()).toBe('x');
  });

  it.each(['snapshot', 'media'] as const)('checks the conversation before reading %s', async route => {
    jest.mocked(loadConversationMetadataReadOnly).mockResolvedValueOnce(undefined);
    expect((await invoke(route)).status).toBe(404);
    expect(reader(route)).not.toHaveBeenCalled();
  });

  it.each(['snapshot', 'media'] as const)('passes the request cancellation signal to %s inspection', async route => {
    const request = new NextRequest('http://localhost/v1/chat/conversations/conversation/model-turns/dispatch');
    const context = { params: Promise.resolve({ conversationId: 'conversation', dispatchId: 'dispatch', mediaId: 'media' }) };
    reader(route).mockResolvedValueOnce(undefined);
    await (route === 'snapshot' ? snapshotGet(request, context) : mediaGet(request, context));
    if (route === 'snapshot') {
      expect(readModelTurnSnapshotResponse).toHaveBeenCalledWith('conversation', 'dispatch', request.signal, false);
    } else {
      expect(readModelTurnMedia).toHaveBeenCalledWith('conversation', 'dispatch', 'media', request.signal);
    }
  });
});


describe('canonical model-turn timeline admission', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    jest.mocked(assertUnlocked).mockResolvedValue(null);
    jest.mocked(assertLocalRequest).mockReturnValue(null);
    jest.mocked(loadConversationMetadataReadOnly).mockResolvedValue({ conversationId: 'conversation' } as SharedState);
  });
  const invoke = () => timelineGet(new NextRequest('http://localhost/v1/chat/conversations/conversation/model-turns'), { params: Promise.resolve({ conversationId: 'conversation' }) });
  it('projects dispatches/results in order while reservation remains held', async () => {
    const turn = { id: 'dispatch', timestamp: 1 };
    const events = [
      { get type() { expect(getConversationLogReadAdmission().active).toBe(1); return 'model:dispatch'; }, turn, timestamp: 2 },
      { type: 'model:dispatch-result', dispatchId: 'dispatch', outcome: 'completed' },
    ];
    jest.mocked(foldConversationLog).mockImplementationOnce((async (_id: string, _covered: unknown, accept: (event: never) => void) =>
      withConversationLogReadAdmission(100, async () => { events.forEach(event => accept(event as never)); })) as typeof foldConversationLog);
    const response = await invoke();
    expect(await response.json()).toEqual({ conversationId: 'conversation', turns: [{ ...turn, timestamp: 2, outcome: 'completed' }] });
    expect(getConversationLogReadAdmission()).toEqual({ active: 0, bytes: 0 });
  });
  it('reports a history that cannot be read instead of an empty timeline', async () => {
    const failure = new Error('disk trouble');
    jest.mocked(foldConversationLog).mockRejectedValueOnce(failure);
    await expect(invoke()).rejects.toBe(failure);
  });
  it('keeps security and missing-state checks ahead of canonical read admission', async () => {
    jest.mocked(assertLocalRequest).mockReturnValueOnce(new NextResponse('forbidden', { status: 403 }));
    expect((await invoke()).status).toBe(403);
    expect(foldConversationLog).not.toHaveBeenCalled();
    jest.mocked(loadConversationMetadataReadOnly).mockResolvedValueOnce(undefined);
    expect((await invoke()).status).toBe(404);
    expect(foldConversationLog).not.toHaveBeenCalled();
  });
});
