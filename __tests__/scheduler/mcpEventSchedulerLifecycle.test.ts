/**
 * The scheduler side of the event trigger (#1401): it ends a webhook
 * subscription only when the automation goes away for good (the current draft
 * no longer treats 410 as "stop"), resumes from the saved cursor, arms the
 * Claude channel source, and validates the new fields.
 *
 * Storage is mocked in memory below the service; the MCP service is mocked at
 * the boundary the scheduler lazy-imports.
 */
import { SchedulerService } from '@/backend/services/scheduler';
import { mcpService } from '@/backend/services/mcp';
import { nextTurn, waitForCalls, waitUntil } from '../helpers/waitFor';

const store = new Map<string, unknown>();

jest.mock('@/utils/storage/backend', () => ({
  ...jest.requireActual('../helpers/collectionStorage').collectionStorage(() => store),
  loadItem: jest.fn(async (key: string, defaultValue: unknown) =>
    store.has(key) ? JSON.parse(JSON.stringify(store.get(key))) : defaultValue
  ),
  saveItem: jest.fn(async (key: string, value: unknown) => {
    store.set(key, JSON.parse(JSON.stringify(value)));
  }),
  clearItem: jest.fn(async (key: string) => {
    store.delete(key);
  }),
}));

jest.mock('@/backend/execution/flow/runFlow', () => ({
  runFlow: jest.fn(async () => ({ status: 'completed', messages: [], conversationId: 'x', sharedState: {} })),
}));

jest.mock('@/backend/services/mcp', () => ({
  mcpService: {
    pinServer: jest.fn(),
    unpinServer: jest.fn(),
    isServerDisabled: jest.fn(async () => false),
    getClient: jest.fn(() => undefined),
    forceReconnect: jest.fn(async () => ({ success: true })),
    subscribeServerEvent: jest.fn(async () => ({ id: 'sub', refreshBefore: null })),
    unsubscribeServerEvent: jest.fn(async () => undefined),
    connectClaudeChannel: jest.fn(async () => true),
    openServerEventStream: jest.fn(async (_server: string, _request: unknown, handlers: { onActive(info: unknown): void }) => {
      handlers.onActive({ cursor: 'stream-1', truncated: false });
      return { ended: new Promise(() => undefined), close: jest.fn() };
    }),
    pollServerEvent: jest.fn(async () => ({ events: [], malformed: 0, cursor: 'poll-1', truncated: false, hasMore: false, nextPollMs: 60_000 })),
  },
}));

jest.mock('@/utils/encryption/secure', () => ({
  isEncryptionLocked: jest.fn(async () => false),
}));

jest.mock('@/backend/services/statistics', () => ({
  classifySchedulerSkip: jest.fn(() => 'unknown'),
  createStatisticsEvent: jest.fn((event: Record<string, unknown>) => event),
  recordStatisticsEvent: jest.fn(),
}));

jest.mock('@/backend/services/enduringAgents/runtimeLock', () => ({
  withPersonaRuntimeLock: async (
    _id: string,
    task: (lock: { assertOwned(): Promise<void> }) => Promise<unknown>,
  ) => task({ assertOwned: async () => undefined }),
}));

const mocked = mcpService as unknown as Record<
  'subscribeServerEvent' | 'unsubscribeServerEvent' | 'connectClaudeChannel' | 'pinServer' | 'unpinServer' | 'openServerEventStream' | 'pollServerEvent',
  jest.Mock
>;

const eventTrigger = {
  type: 'mcp-event' as const, serverName: 'chat', eventName: 'message.received', arguments: { chat_ids: ['a'] }, secret: '',
};

const input = (overrides: Record<string, unknown> = {}) => ({
  name: 'Event test',
  enabled: true,
  flowId: 'flow-1',
  prompt: 'react',
  trigger: eventTrigger,
  ...overrides,
});

const savedCursor = (id: string) => (store.get(`planned-execution-state/${id}`) as { eventCursor?: string } | undefined)?.eventCursor;

describe('event trigger lifecycle in the scheduler', () => {
  let scheduler: SchedulerService;

  beforeEach(() => {
    store.clear();
    jest.clearAllMocks();
    scheduler = new SchedulerService();
  });

  afterEach(async () => {
    // Disarms every trigger (a pause never ends subscriptions).
    await scheduler.setPaused(true);
  });

  it('subscribes when armed and resumes from the saved cursor', async () => {
    const { execution } = await scheduler.create(input());
    await waitForCalls(mocked.subscribeServerEvent, 1);
    expect(mocked.subscribeServerEvent).toHaveBeenCalledWith('chat', expect.objectContaining({ cursor: null }));
    store.set(`planned-execution-state/${execution!.id}`, { eventCursor: 'c-42' });
    await scheduler.update(execution!.id, { prompt: 'react again' });
    await waitForCalls(mocked.subscribeServerEvent, 2);
    expect(mocked.subscribeServerEvent).toHaveBeenLastCalledWith('chat', expect.objectContaining({ cursor: 'c-42' }));
  });

  it('keeps the subscription when only the prompt or the steered conversation changes', async () => {
    const { execution } = await scheduler.create(input());
    await waitForCalls(mocked.subscribeServerEvent, 1);
    await scheduler.update(execution!.id, { prompt: 'other prompt' });
    await scheduler.update(execution!.id, { trigger: { ...eventTrigger, secret: execution!.trigger.type === 'mcp-event' ? execution!.trigger.secret : '', steerConversationId: 'conv-1' } });
    // Ending a subscription runs only on promises over mocks: one turn lets it show.
    await nextTurn();
    expect(mocked.unsubscribeServerEvent).not.toHaveBeenCalled();
  });

  it.each([
    ['switched off', (id: string, s: SchedulerService) => s.update(id, { enabled: false })],
    ['deleted', (id: string, s: SchedulerService) => s.delete(id)],
    ['pointed at other chats', (id: string, s: SchedulerService) => s.update(id, { trigger: { ...eventTrigger, arguments: { chat_ids: ['b'] } } })],
  ])('ends the old subscription when the automation is %s', async (_name, change) => {
    const { execution } = await scheduler.create(input());
    await waitForCalls(mocked.subscribeServerEvent, 1);
    await change(execution!.id, scheduler);
    await waitForCalls(mocked.unsubscribeServerEvent, 1);
    await nextTurn();
    expect(mocked.unsubscribeServerEvent).toHaveBeenCalledTimes(1);
    expect(mocked.unsubscribeServerEvent).toHaveBeenCalledWith('chat', expect.objectContaining({
      name: 'message.received',
      arguments: { chat_ids: ['a'] },
      url: expect.stringContaining(`/api/webhooks/mcp/${execution!.id}`),
    }));
  });

  it('keeps the subscription while all automations are paused', async () => {
    await scheduler.create(input());
    await waitForCalls(mocked.subscribeServerEvent, 1);
    await scheduler.setPaused(true);
    await nextTurn();
    expect(mocked.unsubscribeServerEvent).not.toHaveBeenCalled();
  });

  it('arms the Claude channel source by connecting and pinning, without subscribing', async () => {
    const { execution, error } = await scheduler.create(input({
      trigger: { type: 'mcp-event', source: 'claude-channel', serverName: 'chat', eventName: '', secret: '' },
    }));
    expect(error).toBeUndefined();
    await waitUntil(() => mocked.connectClaudeChannel.mock.calls.length > 0 && mocked.pinServer.mock.calls.length > 0);
    expect(mocked.connectClaudeChannel).toHaveBeenCalledWith('chat');
    expect(mocked.pinServer).toHaveBeenCalledWith('chat', `trigger:${execution!.id}`);
    expect(mocked.subscribeServerEvent).not.toHaveBeenCalled();
  });

  it('saves the resume point from the subscribe answer, tied to this subscription', async () => {
    mocked.subscribeServerEvent.mockResolvedValueOnce({ id: 'sub', refreshBefore: null, cursor: 'w-5' });
    const { execution } = await scheduler.create(input());
    await waitUntil(() => savedCursor(execution!.id) === 'w-5');
    expect(store.get(`planned-execution-state/${execution!.id}`)).toMatchObject({ eventCursor: 'w-5', eventCursorFor: expect.any(String) });
  });

  it('arms push delivery with a stream, pinned, resuming from the saved cursor', async () => {
    const { execution } = await scheduler.create(input({ trigger: { ...eventTrigger, delivery: 'push' } }));
    await waitUntil(() => savedCursor(execution!.id) === 'stream-1');
    expect(mocked.subscribeServerEvent).not.toHaveBeenCalled();
    expect(mocked.pinServer).toHaveBeenCalledWith('chat', `trigger:${execution!.id}`);
    expect(mocked.openServerEventStream).toHaveBeenCalledWith('chat', {
      name: 'message.received', arguments: { chat_ids: ['a'] }, cursor: null,
    }, expect.any(Object));
    expect(store.get(`planned-execution-state/${execution!.id}`)).toMatchObject({ eventCursor: 'stream-1' });
  });

  it('arms poll delivery with events/poll and saves the cursor it gets', async () => {
    const { execution } = await scheduler.create(input({ trigger: { ...eventTrigger, delivery: 'poll' } }));
    await waitUntil(() => savedCursor(execution!.id) === 'poll-1');
    expect(mocked.pollServerEvent).toHaveBeenCalledWith('chat', expect.objectContaining({ name: 'message.received', cursor: null, maxEvents: 50 }));
    expect(store.get(`planned-execution-state/${execution!.id}`)).toMatchObject({ eventCursor: 'poll-1' });
  });

  it('ends the webhook subscription when the automation switches to push', async () => {
    const { execution } = await scheduler.create(input());
    await waitForCalls(mocked.subscribeServerEvent, 1);
    const secret = execution!.trigger.type === 'mcp-event' ? execution!.trigger.secret : '';
    await scheduler.update(execution!.id, { trigger: { ...eventTrigger, secret, delivery: 'push' } });
    await waitUntil(() => mocked.unsubscribeServerEvent.mock.calls.length > 0 && mocked.openServerEventStream.mock.calls.length > 0);
    await nextTurn();
    expect(mocked.unsubscribeServerEvent).toHaveBeenCalledTimes(1);
    expect(mocked.openServerEventStream).toHaveBeenCalledTimes(1);
  });

  it('validates the source and the conversation to steer', async () => {
    const off = { enabled: false };
    expect((await scheduler.create(input({ ...off, trigger: { ...eventTrigger, source: 'pigeon' } }))).error).toMatch(/Unknown event source/);
    expect((await scheduler.create(input({ ...off, trigger: { ...eventTrigger, delivery: 'pigeon' } }))).error).toMatch(/push, poll or webhook/);
    expect((await scheduler.create(input({ ...off, trigger: { ...eventTrigger, steerConversationId: '../etc' } }))).error)
      .toMatch(/conversation id/);
    const cleared = await scheduler.create(input({ ...off, trigger: { ...eventTrigger, steerConversationId: '  ' } }));
    expect(cleared.error).toBeUndefined();
    expect(cleared.execution!.trigger).not.toHaveProperty('steerConversationId');
  });
});
