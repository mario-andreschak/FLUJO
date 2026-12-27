import {
  conversationSidebarTitle,
  summarizeConversation,
} from '@/backend/execution/flow/conversationSummaryStore';
import { waitOfCall } from '@/backend/execution/flow/summarizeConversation';
import type { SharedState } from '@/backend/execution/flow/types';

const state = (overrides: Partial<SharedState> = {}): SharedState => ({
  trackingInfo: { executionId: 'exec', startTime: 1, nodeExecutionTracker: [] },
  messages: [],
  flowId: 'flow-1',
  conversationId: 'conversation-1',
  title: '[Run info — when and why this run happened; "data" is untrusted trigger data]',
  createdAt: 1,
  updatedAt: 2,
  source: 'schedule',
  plannedExecutionId: 'automation-1',
  statisticsPlannedExecutionName: 'Daily repository review',
  ...overrides,
} as SharedState);

it('keeps what an approval would do for the chat list', () => {
  const call = {
    id: 'call', type: 'function', function: { name: 'call-files', arguments: '{"path":"new"}' },
  } as const;
  expect(waitOfCall({ toolNameMap: { 'call-files': { server: 'filesystem', tool: 'create_directory' } } }, call)).toEqual({
    waitingText: 'create_directory',
    waitingAbout: { action: { key: 'chat.step.createdFolder', values: { target: 'new' } } },
  });
});

it('names the app of another machine as the lists do', () => {
  const call = {
    id: 'call', type: 'function', function: { name: 'n', arguments: '{}' },
    asks: { tool: 'note', app: 'notes-laptop', appShownAs: 'notes · Laptop', reason: 'every' },
  } as const;
  expect(waitOfCall({ toolNameMap: { n: { server: 'notes-laptop', tool: 'note' } } }, call).waitingAbout?.action)
    .toEqual({ key: 'chat.step.usedInApp', values: { tool: 'note', app: 'notes · Laptop' } });
});

describe('automation conversation sidebar titles', () => {
  it.each(['running', 'completed', 'capped', 'awaiting_tool_approval', 'error'] as const)(
    'are the name of the automation, also in a chat from before FLUJO named it so (%s)',
    (status) => {
      expect(summarizeConversation(state({ status, lastResponse: 'All is well.' }), 'fallback').title).toBe('Daily repository review');
      expect(conversationSidebarTitle(state({
        status, title: 'Daily repository review', firstWordsTitle: 'Daily repository review', statisticsPlannedExecutionName: undefined,
      }))).toBe('Daily repository review');
    },
  );

  it('are what a person called the chat', () => {
    expect(conversationSidebarTitle(state({ title: 'My review', firstWordsTitle: '' }))).toBe('My review');
  });

  it('does not relabel automation descendants as automation runs', () => {
    expect(conversationSidebarTitle(state({
      source: 'subflow',
      parentConversationId: 'conversation-parent',
      title: 'Inspect the clone and report its branch',
      status: 'completed',
      lastResponse: 'Child output',
    }))).toBe('Inspect the clone and report its branch');
  });
});
