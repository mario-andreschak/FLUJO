import type OpenAI from 'openai';
import { v4 as uuidv4 } from 'uuid';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { A2A_UNREACHABLE_STATUS } from '@/shared/a2aModels';
import { linkedA2AWorkRefusal } from '@/backend/services/a2a/access';
import {
  chatStart, instructionsDigest, loadA2AChatMemory, saveA2AChatMemory, startsWith,
  type A2AChatMemory, type A2AChatOwner, type A2AChatTurn,
} from '@/backend/services/a2a/chatMemory';
import { cancelA2ATask, followA2ATask, invokeA2AEndpoint, type A2ACall, type A2ACallOptions } from '@/backend/services/a2a/client';
import { a2aPeerAuthToken, A2APeerNotFoundError, getStoredA2APeer } from '@/backend/services/a2a/peers';
import { A2ACallError } from '@/backend/services/a2a/transport';
import type { A2AInvokeResult } from '@/shared/types/a2a';
import { modelCallerOf } from './modelCaller';
import { createRecordedAt } from './recordedAt';
import { observeSdkRequest, type CompletionAdapter, type CompletionInput, type CompletionResult } from './types';

/**
 * An outside agent as an AI of this FLUJO. It gets the chat as text, works with the tools it has where it runs, and
 * keeps its own conversation: each turn sends only what is new, and everything when the history here changed.
 */

export class A2AModelError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) {
    super(message);
    this.name = 'A2AModelError';
  }
}

export function a2aModelRefusal(input: Pick<CompletionInput, 'caller' | 'directCompletion'>): A2AModelError | null {
  const linkedWork = linkedA2AWorkRefusal();
  if (linkedWork) return new A2AModelError(linkedWork, 403, 'a2a_model_not_for_linked_work');
  if (modelCallerOf(input) === 'outside-app' && input.directCompletion) {
    return new A2AModelError('This model is an outside agent that the person connected to FLUJO. Other apps cannot use it '
      + 'through FLUJO: connect them to the agent itself, or choose another model.', 403, 'a2a_model_not_for_outside_apps');
  }
  return null;
}

const NOT_TEXT = '[This message has pictures or files. Outside agents get text only, so FLUJO did not send them.]';

function textOf(content: OpenAI.ChatCompletionMessageParam['content']): string {
  if (typeof content === 'string') return content.trim();
  const parts = Array.isArray(content) ? content : [];
  const text = parts.map((part) => ('text' in part && typeof part.text === 'string' ? part.text : '')).filter(Boolean).join('\n');
  return [text.trim(), ...(parts.some((part) => !('text' in part)) ? [NOT_TEXT] : [])].filter(Boolean).join('\n');
}

function chatOf(input: CompletionInput): { instructions: string; turns: A2AChatTurn[] } {
  const instructions: string[] = [];
  const turns: A2AChatTurn[] = [];
  for (const message of input.messages.slice(0, input.messages.length - (input.ephemeralTailCount ?? 0))) {
    const text = textOf(message.content);
    if (!text) continue;
    if (message.role === 'system' || message.role === 'developer') instructions.push(text);
    else turns.push({ role: message.role === 'assistant' || message.role === 'tool' ? message.role : 'user', text });
  }
  return { instructions: instructions.join('\n\n'), turns };
}

const SPEAKER = { user: 'User', assistant: 'Assistant', tool: 'Tool' } as const;

function asText(instructions: string, turns: readonly A2AChatTurn[]): string {
  if (!instructions && turns.length === 1 && turns[0].role === 'user') return turns[0].text;
  return [...(instructions ? [`System:\n${instructions}`] : []), ...turns.map(({ role, text }) => `${SPEAKER[role]}:\n${text}`)].join('\n\n');
}

function modelError(error: unknown): unknown {
  if (error instanceof A2APeerNotFoundError) return new A2AModelError(error.message, 404, 'a2a_agent_removed');
  if (!(error instanceof A2ACallError)) return error;
  return error.failure === 'refused'
    ? new A2AModelError(error.message, 400, 'a2a_agent_refused')
    : new A2AModelError(error.message, 503, 'a2a_agent_unreachable');
}

/** The conversation of one step here with one outside agent. */
class A2AChat {
  private readonly owner?: A2AChatOwner;
  private readonly chat: ReturnType<typeof chatOf>;

  constructor(
    private readonly input: CompletionInput,
    private readonly endpointUrl: string,
    private readonly skillId: string | undefined,
    private readonly options: A2ACallOptions,
  ) {
    this.chat = chatOf(input);
    const { conversationId, nodeId } = input;
    if (conversationId && nodeId) this.owner = { conversationId, nodeId, modelId: input.model.id };
  }

  async answer(): Promise<A2AInvokeResult> {
    const memory = this.owner ? await loadA2AChatMemory(this.owner) : {};
    const { running } = memory;
    if (running) {
      if (running.messages === this.chat.turns.length && startsWith(this.chat.turns, running)) {
        const result = await this.goOn(running, memory);
        if (result) return result;
      } else {
        void cancelA2ATask(this.endpointUrl, running.taskId, this.options);
      }
    }
    return (await this.sendWhatIsNew(memory)) ?? this.sendEverything();
  }

  /** The answer to a question from before a restart; undefined when the agent no longer knows it. */
  private async goOn(running: NonNullable<A2AChatMemory['running']>, memory: Partial<A2AChatMemory>): Promise<A2AInvokeResult | undefined> {
    try {
      return await this.keep(await followA2ATask(this.endpointUrl, running, this.options));
    } catch (error) {
      await this.finished(memory);
      if (error instanceof A2ACallError && error.rpcCode !== undefined) return undefined;
      throw error;
    }
  }

  private async sendWhatIsNew(memory: Partial<A2AChatMemory>): Promise<A2AInvokeResult | undefined> {
    const { instructions, turns } = this.chat;
    const { contextId, messages, digest, waitingTaskId } = memory;
    if (!contextId || messages === undefined || digest === undefined || messages >= turns.length) return undefined;
    if (!startsWith(turns, { messages, digest })) return undefined;
    const changed = instructionsDigest(instructions) === memory.instructions ? '' : instructions;
    const forgotten = new AbortController();
    const { signal } = this.options;
    try {
      return await this.send({
        message: asText(changed, turns.slice(messages)),
        contextId,
        ...(waitingTaskId ? { taskId: waitingTaskId } : {}),
      }, memory, {
        signal: signal ? AbortSignal.any([signal, forgotten.signal]) : forgotten.signal,
        onTask: (task) => { if (task.contextId && task.contextId !== contextId) forgotten.abort(); },
      });
    } catch (error) {
      const refused = error instanceof A2ACallError && error.rpcCode !== undefined;
      if (signal?.aborted || (!forgotten.signal.aborted && !refused)) throw error;
      return undefined;
    }
  }

  private sendEverything(): Promise<A2AInvokeResult> {
    return this.send({ message: asText(this.chat.instructions, this.chat.turns) || 'Hello' }, {}, {});
  }

  private async send(call: A2ACall, memory: Partial<A2AChatMemory>, options: A2ACallOptions): Promise<A2AInvokeResult> {
    try {
      const result = await invokeA2AEndpoint(this.endpointUrl, { ...call, ...(this.skillId ? { skillId: this.skillId } : {}) }, {
        ...this.options,
        ...options,
        onTask: async (task) => {
          await options.onTask?.(task);
          if (!options.signal?.aborted) await this.remember({ ...memory, running: { ...chatStart(this.chat.turns), ...task } });
        },
      });
      return await this.keep(result);
    } catch (error) {
      await this.finished(memory);
      throw error;
    }
  }

  private remember(memory: Partial<A2AChatMemory>): Promise<void> {
    return this.owner ? saveA2AChatMemory(this.owner, memory) : Promise.resolve();
  }

  /** The question is over without an answer that counts; the agent still knows what it knew before. */
  private async finished({ running: _over, ...memory }: Partial<A2AChatMemory>): Promise<void> {
    await this.remember(memory);
  }

  private async keep(result: A2AInvokeResult): Promise<A2AInvokeResult> {
    const { instructions, turns } = this.chat;
    await this.remember(result.contextId ? {
      ...chatStart([...turns, { role: 'assistant', text: result.answer }]),
      contextId: result.contextId,
      instructions: instructionsDigest(instructions),
      ...(result.state === 'input-required' && result.taskId ? { waitingTaskId: result.taskId } : {}),
    } : {});
    return result;
  }
}

export class A2AAdapter implements CompletionAdapter {
  createStreamCompletion(input: CompletionInput): Promise<CompletionResult> {
    return this.createCompletion(input);
  }

  async createCompletion(input: CompletionInput): Promise<CompletionResult> {
    const refused = a2aModelRefusal(input);
    if (refused) throw refused;
    const { model, signal } = input;
    const messageId = `stream_a2a_${Date.now()}_${uuidv4()}`;
    try {
      const peer = model.a2a ? await getStoredA2APeer(model.a2a.peerId) : null;
      if (!peer) throw new A2APeerNotFoundError();
      const authToken = await a2aPeerAuthToken(peer);
      const chat = new A2AChat(input, peer.endpointUrl, model.a2a?.skillId, {
        ...(authToken ? { authToken } : {}),
        ...(signal ? { signal } : {}),
        streaming: peer.card.capabilities.streaming,
        waitUntilReachable: input.keepTrying !== false,
        onText: (contentDelta) => input.onModelDelta?.({ messageId, contentDelta }),
        onReachable: (reachable) => input.onSessionEvent?.({ kind: A2A_UNREACHABLE_STATUS, state: reachable ? 'back' : 'waiting' }),
      });
      const { answer } = await observeSdkRequest(input,
        { adapter: 'a2a', operation: 'a2a.message', request: { agent: peer.name, address: peer.endpointUrl }, wireMessages: input.messages },
        () => chat.answer());
      const message: FlujoChatMessage = { id: messageId, timestamp: createRecordedAt()(), role: 'assistant', content: answer };
      input.onTranscriptMessage?.(message);
      const completion: OpenAI.Chat.Completions.ChatCompletion = {
        id: `a2a_${uuidv4()}`,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: model.name,
        choices: [{ index: 0, finish_reason: 'stop', logprobs: null, message: { role: 'assistant', content: answer, refusal: null } }],
      };
      return { completion, transcript: [message], liveMessageId: messageId, contextUsage: null };
    } catch (error) {
      throw modelError(error);
    }
  }
}
