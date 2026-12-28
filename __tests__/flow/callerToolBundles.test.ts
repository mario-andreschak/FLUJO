import type OpenAI from 'openai';
import * as routeWait from '@/backend/execution/flow/callerToolWait';
import * as routeToolSets from '@/backend/execution/flow/toolSets';
import { waitUntil } from '../helpers/waitFor';

const appTool: OpenAI.ChatCompletionFunctionTool = {
  type: 'function',
  function: {
    name: 'read_marker',
    description: 'Read marker',
    parameters: { type: 'object', properties: { path: { type: 'string' } } },
  },
};

describe('caller tools across separate module copies', () => {
  it('offers caller tools and delivers results when startup and route copies both load callerToolWait', async () => {
    let startupWait!: typeof routeWait;
    jest.isolateModules(() => {
      startupWait = jest.requireActual('@/backend/execution/flow/callerToolWait');
    });

    const conversationId = 'caller-tool-across-copies';
    const withdraw = routeWait.offerCallerTools(conversationId, [appTool], () => undefined);
    try {
      const offered = routeToolSets.toolSetToolsFor([routeWait.CALLER_TOOL_SET], { conversationId }, new Set());
      expect(offered.map(tool => tool.name)).toEqual(['read_marker']);

      const pending = routeToolSets.executeToolSetTool('read_marker', { path: 'note.txt' }, { conversationId });
      await waitUntil(() => startupWait.callsWaitingForCaller(conversationId).length === 1, {
        waitingFor: 'the handed-out caller tool call to appear across copies',
      });

      const [call] = routeWait.callsWaitingForCaller(conversationId);
      expect(call).toMatchObject({ name: 'read_marker' });
      expect(
        routeWait.deliverCallerToolResults([
          { callId: call.id, result: { content: [{ type: 'text', text: 'marker-value' }] } },
        ]),
      ).toBe(true);
      await expect(pending).resolves.toEqual({ success: true, text: 'marker-value' });
    } finally {
      withdraw();
    }
  });

  it('delivers route tool results to a run resumed with caller tools in the startup copy', async () => {
    let startupWait!: typeof routeWait;
    let startupToolSets!: typeof routeToolSets;
    jest.isolateModules(() => {
      startupWait = jest.requireActual('@/backend/execution/flow/callerToolWait');
      startupToolSets = jest.requireActual('@/backend/execution/flow/toolSets');
    });

    const conversationId = 'resumed-in-startup-answered-in-route';
    const withdraw = startupWait.offerCallerTools(conversationId, [appTool], () => undefined, true);
    try {
      startupToolSets.toolSetToolsFor([startupWait.CALLER_TOOL_SET], { conversationId }, new Set());
      const pending = startupToolSets.executeToolSetTool('read_marker', { path: 'resumed.txt' }, { conversationId });
      await waitUntil(() => startupWait.callsWaitingForCaller(conversationId).length === 1, {
        waitingFor: 'the startup copy to hand out the caller tool call',
      });
      expect(routeWait.callsWaitingForCaller(conversationId)).toHaveLength(1);

      const [call] = routeWait.callsWaitingForCaller(conversationId);
      expect(
        routeWait.deliverCallerToolResults([
          { callId: call.id, result: { content: [{ type: 'text', text: 'from-route' }] } },
        ]),
      ).toBe(true);
      await expect(pending).resolves.toEqual({ success: true, text: 'from-route' });
    } finally {
      withdraw();
    }
  });
});
