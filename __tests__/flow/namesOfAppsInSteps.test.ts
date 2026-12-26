import type { ModelCallResult } from '@/backend/execution/flow/types/modelHandler';
import { materializeModelTurn, type ModelTurnContext } from '@/backend/execution/flow/handlers/modelTurnResult';

jest.mock('@/backend/services/fleet/shownServerName', () => ({
  shownAppNames: async () => new Map([['notes-laptop', 'notes · Laptop'], ['notes', 'notes']]),
}));

const toolNameMap = { 'notes-laptop_note': { server: 'notes-laptop', tool: 'note' }, notes_note: { server: 'notes', tool: 'note' } };
const calls = Object.keys(toolNameMap).map(name => ({ id: `call-${name}`, type: 'function', function: { name, arguments: '{}' } }));

test('a call keeps the name its app was listed by, so that its step says the machine as the card did', async () => {
  const context = { modelId: 'm', messages: [], toolNameMap, liveMessageIds: new Set() } as unknown as ModelTurnContext;
  const answer = { success: true, fullResponse: { choices: [{ message: { role: 'assistant', content: '', tool_calls: calls } }] } } as unknown as ModelCallResult;
  const turn = await materializeModelTurn(context, answer);
  const { messages } = (turn as unknown as { value: { messages: Array<{ mcpToolCalls?: object }> } }).value;
  expect(messages.at(-1)?.mcpToolCalls).toEqual({
    'call-notes-laptop_note': { serverName: 'notes-laptop', toolName: 'note', shownAs: 'notes · Laptop' },
    'call-notes_note': { serverName: 'notes', toolName: 'note' },
  });
});
