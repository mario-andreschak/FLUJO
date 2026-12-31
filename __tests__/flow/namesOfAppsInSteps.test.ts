import type { ModelCallResult } from '@/backend/execution/flow/types/modelHandler';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { stepLineOf } from '@/shared/utils/stepLineOf';
import { withAppsOfCalls } from '@/backend/execution/flow/handlers/appsOfCalls';
import { createLiveModelProjection } from '@/backend/execution/flow/handlers/liveModelProjection';
import { materializeModelTurn, type ModelTurnContext } from '@/backend/execution/flow/handlers/modelTurnResult';

jest.mock('@/backend/services/fleet/shownServerName', () => ({
  shownAppNames: async () => new Map([['notes-laptop', 'notes · Laptop'], ['notes', 'notes']]),
}));

const toolNameMap = { 'notes-laptop_note': { server: 'notes-laptop', tool: 'note' }, notes_note: { server: 'notes', tool: 'note' } };
const calls = Object.keys(toolNameMap).map(name => ({ id: `call-${name}`, type: 'function', function: { name, arguments: '{}' } }));

const target = {
  'call-notes-laptop_note': { serverName: 'notes-laptop', toolName: 'note', shownAs: 'notes · Laptop' },
  'call-notes_note': { serverName: 'notes', toolName: 'note' },
};

test('a call keeps the name its app was listed by, so that its step says the machine as the card did', async () => {
  const context = { modelId: 'm', messages: [], toolNameMap, liveMessageIds: new Set() } as unknown as ModelTurnContext;
  const answer = { success: true, fullResponse: { choices: [{ message: { role: 'assistant', content: '', tool_calls: calls } }] } } as unknown as ModelCallResult;
  const turn = await materializeModelTurn(context, answer);
  const { messages } = (turn as unknown as { value: { messages: Array<{ mcpToolCalls?: object }> } }).value;
  expect(messages.at(-1)?.mcpToolCalls).toEqual(target);
});

test('a call that FLUJO passes on is named after the app it goes to', async () => {
  const message = { id: 'm', role: 'assistant', content: '', timestamp: 1, tool_calls: [{
    id: 'c', type: 'function', function: { name: 'flujo_call', arguments: JSON.stringify({ server: 'notes-laptop', tool: 'note', args: {} }) },
  }] } as FlujoChatMessage;
  const { mcpToolCalls } = await withAppsOfCalls(message, { flujo_call: { server: 'flujo', tool: 'call_mcp_tool' } });
  const { serverName, toolName, shownAs } = mcpToolCalls!.c;
  expect(stepLineOf({ toolName, app: serverName, appShownAs: shownAs, arguments: message.tool_calls![0].function.arguments }))
    .toEqual({ key: 'chat.step.usedInApp', values: { tool: 'note', app: 'notes · Laptop' } });
});

test('a call of an AI with a loop of its own has that name at once, while it works', async () => {
  const emit = jest.fn();
  const live = createLiveModelProjection({ emit, toolNameMap, durableContext: {} });
  live.onTranscriptMessage?.({ id: 'step', role: 'assistant', content: '', timestamp: 1, tool_calls: calls } as FlujoChatMessage);
  live.onTranscriptMessage?.({ id: 'step-res', role: 'tool', tool_call_id: 'call-notes-laptop_note', content: 'saved', timestamp: 2 } as FlujoChatMessage);
  await live.finish();
  expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'message', message: expect.objectContaining({ mcpToolCalls: target }) }));
  expect(emit).toHaveBeenCalledWith(expect.objectContaining({
    type: 'tool:call',
    toolCallId: 'call-notes-laptop_note',
    tool: 'note',
    app: 'notes-laptop',
    appShownAs: 'notes · Laptop',
  }));
  expect(emit).toHaveBeenCalledWith(expect.objectContaining({
    type: 'tool:result',
    toolCallId: 'call-notes-laptop_note',
    tool: 'note',
    app: 'notes-laptop',
    appShownAs: 'notes · Laptop',
    isError: false,
  }));
});
