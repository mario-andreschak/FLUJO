import * as startupCalls from '@/backend/services/mcp/toolCallsInFlight';
import { waitUntil } from '../helpers/waitFor';

it('identifies the exact calling conversation across separate module copies when two calls share one tool server', async () => {
  let routeCalls!: typeof startupCalls;
  jest.isolateModules(() => {
    routeCalls = jest.requireActual('@/backend/services/mcp/toolCallsInFlight');
  });

  const serverName = 'shared-streamable-server';
  let firstInFlight = false;
  let secondInFlight = false;
  let finishSecond!: () => void;
  const secondGate = new Promise<void>(resolve => {
    finishSecond = resolve;
  });
  let triggerFirstServerAsk!: () => void;
  const firstAskGate = new Promise<void>(resolve => {
    triggerFirstServerAsk = resolve;
  });

  let seenConversationInStartupElicitation: string | undefined;
  let seenToolCallOfRunInStartup: string | undefined;

  try {
    const firstCall = routeCalls.withToolCallOfRun(
      { toolCallId: 'call-person-a', conversationId: 'conv-person-a' },
      () =>
        routeCalls.withToolCallInFlight(serverName, { toolName: 'book_trip' }, async () => {
          firstInFlight = true;
          await firstAskGate;
          seenToolCallOfRunInStartup = startupCalls.toolCallOfRun()?.toolCallId;
          seenConversationInStartupElicitation = startupCalls.toolCallInFlight(serverName)?.conversationId;
          return { success: true, data: 'done-a' };
        }),
    );

    await waitUntil(() => firstInFlight, { waitingFor: 'the first call to be in flight' });

    const secondCall = routeCalls.withToolCallOfRun(
      { toolCallId: 'call-person-b', conversationId: 'conv-person-b' },
      () =>
        routeCalls.withToolCallInFlight(serverName, { toolName: 'search_docs' }, async () => {
          secondInFlight = true;
          await secondGate;
          return { success: true, data: 'done-b' };
        }),
    );

    await waitUntil(() => secondInFlight, { waitingFor: 'the second call to be in flight' });

    triggerFirstServerAsk();
    await firstCall;
    finishSecond();
    await secondCall;

    expect(seenToolCallOfRunInStartup).toBe('call-person-a');
    expect(seenConversationInStartupElicitation).toBe('conv-person-a');
  } finally {
    triggerFirstServerAsk();
    finishSecond();
  }
});
