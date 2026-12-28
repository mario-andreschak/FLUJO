/** @jest-environment node */
/**
 * Everyday combinations for outside programs that use FLUJO as their AI, their agent or their app:
 * real client libraries against the real FLUJO server, routes, runs, files and restarts, with a played AI.
 */
import OpenAI from 'openai';
import Anthropic from '@anthropic-ai/sdk';
import { RealChatServer } from '../helpers/realChatServer';

jest.setTimeout(120_000);

let flujo: RealChatServer;

const openAiClient = (headers?: Record<string, string>) =>
  new OpenAI({
    baseURL: `${flujo.address}/v1`,
    apiKey: 'flujo',
    maxRetries: 0,
    ...(headers ? { defaultHeaders: headers } : {}),
  });

const anthropicClient = (headers?: Record<string, string>) =>
  new Anthropic({
    baseURL: flujo.address,
    apiKey: 'flujo',
    maxRetries: 0,
    ...(headers ? { defaultHeaders: headers } : {}),
  });

beforeAll(async () => {
  flujo = await RealChatServer.start();
});

afterAll(async () => {
  await flujo.close();
});

describe('clear errors of the right kind across outside client libraries', () => {
  it.each([
    {
      name: 'unknown workspace on /v1/models list',
      ask: () => openAiClient({ 'x-flujo-workspace': 'missing-workspace' }).models.list(),
      kind: 'openai' as const,
      status: 404,
      code: 'UNKNOWN_WORKSPACE',
      type: 'invalid_request_error',
    },
    {
      name: 'unknown workspace on /v1/models/{id} retrieve',
      ask: () => openAiClient({ 'x-flujo-workspace': 'missing-workspace' }).models.retrieve('model-played'),
      kind: 'openai' as const,
      status: 404,
      code: 'UNKNOWN_WORKSPACE',
      type: 'invalid_request_error',
    },
    {
      name: 'invalid workspace name on /v1/chat/completions',
      ask: () => openAiClient({ 'x-flujo-workspace': '../bad' }).chat.completions.create({
        model: 'model-played',
        messages: [{ role: 'user', content: 'hello' }],
      }),
      kind: 'openai' as const,
      status: 400,
      code: 'invalid_request',
      type: 'invalid_request_error',
    },
    {
      name: 'unknown workspace on /v1/chat/completions',
      ask: () => openAiClient({ 'x-flujo-workspace': 'missing-workspace' }).chat.completions.create({
        model: 'flow-Agent',
        messages: [{ role: 'user', content: 'hello' }],
      }),
      kind: 'openai' as const,
      status: 404,
      code: 'UNKNOWN_WORKSPACE',
      type: 'invalid_request_error',
    },
    {
      name: 'unknown workspace on /v1/responses',
      ask: () => openAiClient({ 'x-flujo-workspace': 'missing-workspace' }).responses.create({
        model: 'model-played',
        input: 'hello',
      }),
      kind: 'openai' as const,
      status: 404,
      code: 'UNKNOWN_WORKSPACE',
      type: 'invalid_request_error',
    },
    {
      name: 'unknown workspace on /v1/messages',
      ask: () => anthropicClient({ 'x-flujo-workspace': 'missing-workspace' }).messages.create({
        model: 'model-played',
        max_tokens: 64,
        messages: [{ role: 'user', content: 'hello' }],
      }),
      kind: 'anthropic' as const,
      status: 404,
      code: undefined,
      type: 'not_found_error',
    },
  ])('returns a structured protocol error for $name', async ({ ask, kind, status, code, type }) => {
    let caught: unknown;
    try {
      await ask();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeDefined();
    if (kind === 'openai') {
      expect(caught).toBeInstanceOf(OpenAI.APIError);
      const apiErr = caught as InstanceType<typeof OpenAI.APIError>;
      expect(apiErr.status).toBe(status);
      expect(typeof apiErr.error).toBe('object');
      expect(apiErr.type).toBe(type);
      expect(apiErr.code).toBe(code);
      expect(apiErr.message).toEqual(expect.any(String));
    } else {
      expect(caught).toBeInstanceOf(Anthropic.APIError);
      const apiErr = caught as InstanceType<typeof Anthropic.APIError>;
      expect(apiErr.status).toBe(status);
      expect((apiErr.error as { error?: { type?: string } })?.error?.type).toBe(type);
    }
  });
});
