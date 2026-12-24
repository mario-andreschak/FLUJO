import { randomUUID } from 'node:crypto';
import { invokeA2AEndpoint, streamA2AEndpointText } from './client';
import { a2aPeerAuthToken, type StoredA2APeerRecord } from './peers';

const A2A_RELAY_TIMEOUT_MS = 30 * 60_000;

function extractOpenAiContent(content: unknown): { text: string; omittedAttachment: boolean } {
  if (typeof content === 'string') return { text: content, omittedAttachment: false };
  if (!Array.isArray(content)) return { text: '', omittedAttachment: Boolean(content) };
  let omittedAttachment = false;
  const text = content
    .map((part) => {
      if (part && typeof part === 'object' && 'text' in part && typeof part.text === 'string') {
        return part.text;
      }
      if (part !== null && part !== undefined) omittedAttachment = true;
      return '';
    })
    .filter(Boolean)
    .join('\n');
  return { text, omittedAttachment };
}

function relayRoleLabel(role: string): string {
  if (role === 'system' || role === 'developer') return 'System';
  if (role === 'assistant') return 'Assistant';
  if (role === 'tool') return 'Tool';
  return 'User';
}

export function buildA2APromptAndContext(
  _peer: StoredA2APeerRecord,
  messages: unknown[],
): { prompt: string; contextId: string } {
  const parsed = messages
    .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object' && !Array.isArray(m)))
    .map((m) => {
      const content = extractOpenAiContent(m.content);
      const attachmentNotice = content.omittedAttachment
        ? '[This message included pictures or files. This A2A agent receives text only, so those attachments were not sent.]'
        : '';
      return {
        role: typeof m.role === 'string' ? m.role : 'user',
        text: [content.text.trim(), attachmentNotice].filter(Boolean).join('\n'),
      };
    })
    .filter((m) => Boolean(m.text));

  const prompt = parsed
    .map(({ role, text }) => `${relayRoleLabel(role)}:\n${text}`)
    .join('\n\n')
    .trim();
  return {
    prompt: prompt || 'User:\nHello',
    contextId: `ctx_relay_${randomUUID()}`,
  };
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export function buildA2ARelayModelsResponse(peer: StoredA2APeerRecord): Response {
  const models = [
    {
      id: peer.card.skills[0]?.id ?? peer.id,
      object: 'model',
      created: Math.floor(peer.createdAt / 1000),
      owned_by: peer.card.provider?.organization ?? 'a2a',
    },
    ...peer.card.skills.slice(1).map((skill) => ({
      id: skill.id,
      object: 'model',
      created: Math.floor(peer.createdAt / 1000),
      owned_by: peer.card.provider?.organization ?? 'a2a',
    })),
  ];
  return Response.json({ object: 'list', data: models }, { headers: { 'cache-control': 'no-store' } });
}

export async function handleA2ARelayChatCompletion(
  peer: StoredA2APeerRecord,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Response> {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const { prompt, contextId } = buildA2APromptAndContext(peer, messages);
  const requestedModel = typeof body.model === 'string' ? body.model.trim() : undefined;
  const matchedSkill = requestedModel
    ? peer.card.skills.find((s) => s.id === requestedModel || s.name === requestedModel)?.id
    : undefined;

  const authToken = await a2aPeerAuthToken(peer);
  const promptTokens = estimateTokens(prompt);
  const created = Math.floor(Date.now() / 1000);
  const modelName = requestedModel || peer.card.skills[0]?.id || peer.id;

  if (body.stream === true) {
    const completionId = `chatcmpl-a2a-${randomUUID()}`;
    const encoder = new TextEncoder();
    const streamAbort = new AbortController();
    const streamSignal = signal ? AbortSignal.any([signal, streamAbort.signal]) : streamAbort.signal;
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let completionChars = 0;
        const enqueue = (payload: string): boolean => {
          try {
            controller.enqueue(encoder.encode(payload));
            return true;
          } catch {
            streamAbort.abort(new Error('The OpenAI stream reader disconnected.'));
            return false;
          }
        };
        try {
          enqueue(`data: ${JSON.stringify({
            id: completionId,
            object: 'chat.completion.chunk',
            created,
            model: modelName,
            choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }],
          })}\n\n`);
          const emitText = (text: string) => {
            completionChars += text.length;
            enqueue(`data: ${JSON.stringify({
              id: completionId,
              object: 'chat.completion.chunk',
              created,
              model: modelName,
              choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
            })}\n\n`);
          };
          if (peer.card.capabilities.streaming) {
            await streamA2AEndpointText(
              peer.endpointUrl,
              {
                message: prompt,
                contextId,
                ...(matchedSkill ? { skillId: matchedSkill } : {}),
              },
              emitText,
              { authToken, signal: streamSignal, timeoutMs: A2A_RELAY_TIMEOUT_MS },
            );
          } else {
            const invoked = await invokeA2AEndpoint(
              peer.endpointUrl,
              {
                message: prompt,
                contextId,
                ...(matchedSkill ? { skillId: matchedSkill } : {}),
              },
              { authToken, signal: streamSignal, timeoutMs: A2A_RELAY_TIMEOUT_MS },
            );
            emitText(invoked.answer);
          }
          const completionTokens = Math.max(1, Math.ceil(completionChars / 4));
          enqueue(`data: ${JSON.stringify({
            id: completionId,
            object: 'chat.completion.chunk',
            created,
            model: modelName,
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: {
              prompt_tokens: promptTokens,
              completion_tokens: completionTokens,
              total_tokens: promptTokens + completionTokens,
            },
          })}\n\n`);
        } catch (error) {
          enqueue(`data: ${JSON.stringify({
            error: {
              message: error instanceof Error ? error.message : 'The A2A peer stream failed.',
              type: 'a2a_stream_error',
            },
          })}\n\n`);
        } finally {
          enqueue('data: [DONE]\n\n');
          try {
            controller.close();
          } catch {
            streamAbort.abort();
          }
        }
      },
      cancel() {
        streamAbort.abort(new Error('The OpenAI stream reader disconnected.'));
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-store',
        connection: 'keep-alive',
      },
    });
  }

  const invoked = await invokeA2AEndpoint(
    peer.endpointUrl,
    {
      message: prompt,
      contextId,
      ...(matchedSkill ? { skillId: matchedSkill } : {}),
    },
    { authToken, signal, timeoutMs: A2A_RELAY_TIMEOUT_MS },
  );
  const completionId = `chatcmpl-a2a-${invoked.taskId ?? randomUUID()}`;
  const completionTokens = estimateTokens(invoked.answer);
  const usage = {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: promptTokens + completionTokens,
  };

  return Response.json(
    {
      id: completionId,
      object: 'chat.completion',
      created,
      model: modelName,
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: invoked.answer },
          finish_reason: 'stop',
        },
      ],
      usage,
    },
    { headers: { 'cache-control': 'no-store' } },
  );
}
