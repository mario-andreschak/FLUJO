import { createHash, randomUUID } from 'node:crypto';
import { invokeA2AEndpoint } from './client';
import type { StoredA2APeerRecord } from './peers';

function extractOpenAiContentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => (part && typeof part === 'object' && 'text' in part && typeof part.text === 'string' ? part.text : ''))
    .filter(Boolean)
    .join('\n');
}

function buildA2APromptAndContext(
  peer: StoredA2APeerRecord,
  messages: unknown[],
): { prompt: string; contextId: string } {
  const parsed = messages
    .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object' && !Array.isArray(m)))
    .map((m) => ({
      role: typeof m.role === 'string' ? m.role : 'user',
      text: extractOpenAiContentText(m.content).trim(),
    }))
    .filter((m) => Boolean(m.text));

  const firstNonSystem = parsed.find((m) => m.role !== 'system');
  const systemText = parsed
    .filter((m) => m.role === 'system')
    .map((m) => m.text)
    .join('\n\n')
    .trim();
  const userAndAssistant = parsed.filter((m) => m.role === 'user' || m.role === 'assistant');
  const latestUser = [...userAndAssistant].reverse().find((m) => m.role === 'user');

  const seed = `${peer.id}\u0000${firstNonSystem?.text ?? ''}`;
  const contextId = `ctx_relay_${createHash('sha256').update(seed).digest('hex').slice(0, 24)}`;

  if (userAndAssistant.length <= 1) {
    const prompt = [systemText ? `Instructions:\n${systemText}` : '', latestUser?.text ?? '']
      .filter(Boolean)
      .join('\n\n')
      .trim();
    return { prompt: prompt || 'Hello', contextId };
  }

  return { prompt: latestUser?.text || 'Continue.', contextId };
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

  const invoked = await invokeA2AEndpoint(
    peer.endpointUrl,
    {
      message: prompt,
      contextId,
      ...(matchedSkill ? { skillId: matchedSkill } : {}),
    },
    {
      authToken: peer.authToken,
      signal,
    },
  );

  const completionId = `chatcmpl-a2a-${invoked.taskId ?? randomUUID()}`;
  const created = Math.floor(Date.now() / 1000);
  const modelName = requestedModel || peer.card.skills[0]?.id || peer.id;

  if (body.stream === true) {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const chunk1 = {
          id: completionId,
          object: 'chat.completion.chunk',
          created,
          model: modelName,
          choices: [{ index: 0, delta: { role: 'assistant', content: invoked.answer }, finish_reason: null }],
        };
        const chunk2 = {
          id: completionId,
          object: 'chat.completion.chunk',
          created,
          model: modelName,
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        };
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk1)}\n\n`));
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk2)}\n\n`));
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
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
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    },
    { headers: { 'cache-control': 'no-store' } },
  );
}
