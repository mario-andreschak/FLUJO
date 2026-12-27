import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { AzureOpenAiAdapter } from '@/backend/services/model/adapters/azureOpenAiAdapter';
import { OpenAiAdapter } from '@/backend/services/model/adapters/openaiAdapter';
import type { Model } from '@/shared/types/model';

let server: Server;
let model: Model;
let answer: string[];

const chunk = (content: string, finish: string | null = null) => `data: ${JSON.stringify({
  id: 'one', object: 'chat.completion.chunk', created: 1, model: 'stand-in',
  choices: [{ index: 0, delta: { content }, finish_reason: finish }],
})}\n\n`;

beforeAll(async () => {
  server = createServer((request, response) => {
    request.resume();
    response.setHeader('Content-Type', 'text/event-stream');
    for (const part of answer) response.write(part);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  model = {
    id: 'stand-in', name: 'stand-in', ApiKey: 'key', provider: 'openai', adapter: 'openai',
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
  };
});
afterAll(() => new Promise((resolve) => server.close(resolve)));

describe.each([['openai', OpenAiAdapter], ['azure', AzureOpenAiAdapter]])('a streamed answer through %s', (_name, Adapter) => {
  const ask = (onModelDelta = jest.fn()) => new Adapter().createStreamCompletion!({
    model, apiKey: 'key', messages: [{ role: 'user', content: 'Tell me' }], onModelDelta,
  });

  it.each([
    ['between two pieces', [chunk('Half an'), chunk(' answer')]],
    ['and every piece had an empty finish reason', [chunk('Half an', ''), chunk(' answer', '')]],
    ['in the middle of a piece', [chunk('Half an'), chunk(' answer'), chunk(' that goes on').slice(0, 40)]],
  ])('is an error and not a finished answer when the connection closes %s', async (_when, parts) => {
    answer = parts;
    const onModelDelta = jest.fn();
    await expect(ask(onModelDelta)).rejects.toMatchObject({ code: 'provider_stream_incomplete', message: expect.stringContaining('broke off') });
    expect(onModelDelta.mock.calls.map(([delta]) => delta.contentDelta).join('')).toBe('Half an answer');
  });

  it.each([
    ['a finish reason', [chunk('Whole'), chunk('', 'stop')]],
    ['[DONE]', [chunk('Whole'), 'data: [DO', 'NE]\n\n']],
    ['a finish reason without the last line end', [chunk('Whole'), chunk('', 'stop').trimEnd(), '\n']],
  ])('is whole when it ends with %s', async (_what, parts) => {
    answer = parts;
    expect((await ask()).completion.choices[0].message.content).toBe('Whole');
  });
});
