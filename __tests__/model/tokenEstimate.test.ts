import type OpenAI from 'openai';
import { estimateWireInputTokens, wireInputEstimator } from '@/backend/execution/flow/handlers/wireTokenEstimate';

const messages: OpenAI.ChatCompletionMessageParam[] = [
  { role: 'user', content: 'Grüße, 世界 "quoted"' },
  { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read', arguments: '{"path":"ä"}' } }] },
  { role: 'user', content: [{ type: 'text', text: 'Look' }, { type: 'image_url', image_url: { url: 'https://example.com/a.png', detail: 'low' } }] },
];
const tools: OpenAI.ChatCompletionFunctionTool[] = [{ type: 'function', function: { name: 'read', description: 'Reads “files”', parameters: { type: 'object' } } }];
const openai = { provider: 'openai', name: 'gpt' } as const, anthropic = { provider: 'openrouter', name: 'anthropic/claude' } as const;

test.each([[undefined, openai], [tools, openai], [tools, anthropic], [undefined, undefined]] as const)('weighs a request as it goes out (%#)', (offered, model) => {
  const sent = [...messages.slice(0, 2), { role: 'user', content: [{ type: 'text', text: 'Look' }, { type: 'image_url', image_url: { url: '[native image]', detail: 'low' } }] }];
  const json = JSON.stringify({ messages: sent, tools: offered ?? [] });
  const expected = 1024 + (model === anthropic ? Buffer.byteLength(json) : Math.ceil(json.length / 4));
  expect(estimateWireInputTokens(messages, offered as typeof tools | undefined, model)).toBe(expected);
});

test('reads the tools once, however many messages are weighed one by one', () => {
  let read = 0;
  const offered = [{ ...tools[0], toJSON: () => { read += 1; return tools[0]; } }] as unknown as typeof tools;
  const weigh = wireInputEstimator(offered, openai);
  for (let index = 0; index < 500; index++) weigh([messages[0]]);
  expect(read).toBe(1);
});
