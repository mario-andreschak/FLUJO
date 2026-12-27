import type OpenAI from 'openai';
import { v4 as uuidv4 } from 'uuid';
import type { FileLeftOut, FlujoChatMessage } from '@/shared/types/chat';
import { mediaTypeFromMime, type ModelMediaPart } from '@/shared/types/model/media';
import { A2A_UNREACHABLE_STATUS } from '@/shared/a2aModels';
import { linkedA2AWorkRefusal } from '@/backend/services/a2a/access';
import { contentForAgent, inputModesOf } from '@/backend/services/a2a/chatFiles';
import {
  chatStart, instructionsDigest, loadA2AChatMemory, saveA2AChatMemory, startsWith,
  type A2AChatMemory, type A2AChatOwner, type A2AChatTurn,
} from '@/backend/services/a2a/chatMemory';
import { cancelA2ATask, followA2ATask, invokeA2AEndpoint, type A2ACall, type A2ACallOptions } from '@/backend/services/a2a/client';
import { A2APeerNotFoundError, withA2APeer } from '@/backend/services/a2a/peers';
import { A2ACallError } from '@/backend/services/a2a/transport';
import type { A2AFile, A2AInvokeResult } from '@/shared/types/a2a';
import { modelCallerOf } from './modelCaller';
import { createRecordedAt } from './recordedAt';
import { observeSdkRequest, type CompletionAdapter, type CompletionInput, type CompletionResult } from './types';

/**
 * An outside agent as an AI of this FLUJO. It gets the chat as text with the files its card says it takes, works with
 * the tools it has where it runs, and keeps its own conversation: each turn sends only what is new, and everything when
 * the history here changed.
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

/** The agent said that it does not take a file its card promised to take. */
const CONTENT_TYPE_NOT_SUPPORTED = -32005;

interface OutsideChat {
  instructions: string;
  turns: A2AChatTurn[];
  /** The files of the question at hand that do not go along. */
  leftOut: FileLeftOut[];
}

async function chatOf(input: CompletionInput, modes: readonly string[]): Promise<OutsideChat> {
  const instructions: string[] = [];
  const turns: A2AChatTurn[] = [];
  let leftOut: FileLeftOut[] = [];
  for (const message of input.messages.slice(0, input.messages.length - (input.ephemeralTailCount ?? 0))) {
    const { text, files, leftOut: missing } = await contentForAgent(message.content, modes);
    leftOut = message.role === 'assistant' ? [] : [...leftOut, ...missing];
    if (!text) continue;
    if (message.role === 'system' || message.role === 'developer') instructions.push(text);
    else turns.push({ role: message.role === 'assistant' || message.role === 'tool' ? message.role : 'user', text, ...(files.length ? { files } : {}) });
  }
  return { instructions: instructions.join('\n\n'), turns, leftOut };
}

function asMedia({ name, mimeType, bytes, uri }: A2AFile): ModelMediaPart {
  return {
    type: mediaTypeFromMime(mimeType),
    ...(name ? { name } : {}),
    ...(mimeType ? { mimeType } : {}),
    ...(bytes === undefined ? { url: uri } : { data: bytes }),
  };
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

/** The files that came with the question at hand. */
function filesOfQuestion(turns: readonly A2AChatTurn[]): FileLeftOut[] {
  return turns.slice(turns.map(({ role }) => role).lastIndexOf('assistant') + 1).flatMap(({ files = [] }) => files)
    .map(({ name, mimeType }) => ({ type: mediaTypeFromMime(mimeType), ...(name ? { name } : {}) }));
}

/** The conversation of one step here with one outside agent. */
class A2AChat {
  private readonly owner?: A2AChatOwner;
  /** The files of the question at hand that the agent did not take, although its card says that it does. */
  refused: FileLeftOut[] = [];

  constructor(
    input: CompletionInput,
    private readonly chat: OutsideChat,
    private readonly endpointUrl: string,
    private readonly skillId: string | undefined,
    private readonly options: A2ACallOptions,
  ) {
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
        ...this.told(changed, messages),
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
    return this.send(this.told(this.chat.instructions, 0), {}, {});
  }

  /** The turns the agent does not know yet, with their files. */
  private told(instructions: string, known: number): A2ACall {
    const turns = this.chat.turns.slice(known);
    const files = turns.flatMap(({ files: attached = [] }) => attached);
    return { message: asText(instructions, turns) || 'Hello', ...(files.length ? { files } : {}) };
  }

  private async send(call: A2ACall, memory: Partial<A2AChatMemory>, options: A2ACallOptions): Promise<A2AInvokeResult> {
    let accepted: Partial<A2AChatMemory> | undefined;
    let pointerSaveFailed = false;
    try {
      return await this.keep(await this.invoke(call, {
        ...this.options,
        ...options,
        onTask: async (task) => {
          await options.onTask?.(task);
          if (!options.signal?.aborted) {
            accepted = { ...memory, running: { ...chatStart(this.chat.turns), ...task } };
            try {
              await this.remember(accepted);
            } catch (error) {
              pointerSaveFailed = true;
              throw error;
            }
          }
        },
      }));
    } catch (error) {
      if (pointerSaveFailed && accepted?.running) {
        await this.remember(accepted);
        const result = await this.goOn(accepted.running, accepted);
        if (result) return result;
      }
      await this.finished(memory);
      throw error;
    }
  }

  private async invoke({ files, ...call }: A2ACall, options: A2ACallOptions): Promise<A2AInvokeResult> {
    const asked = { ...call, ...(this.skillId ? { skillId: this.skillId } : {}) };
    try {
      return await invokeA2AEndpoint(this.endpointUrl, { ...asked, files }, options);
    } catch (error) {
      if (!files || !(error instanceof A2ACallError) || error.rpcCode !== CONTENT_TYPE_NOT_SUPPORTED) throw error;
      this.refused = filesOfQuestion(this.chat.turns);
      const message = `${call.message}\n[You did not take the attached files, so they were left out.]`;
      return invokeA2AEndpoint(this.endpointUrl, { ...asked, message }, options);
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
      ...chatStart(result.answer ? [...turns, { role: 'assistant', text: result.answer }] : turns),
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
      if (!model.a2a) throw new A2APeerNotFoundError();
      const { peerId, skillId } = model.a2a;
      const { answer, files, leftOut } = await withA2APeer(peerId, async (peer, callOptions) => {
        const outside = await chatOf(input, inputModesOf(peer.card, skillId));
        const chat = new A2AChat(input, outside, peer.endpointUrl, skillId, {
          ...callOptions,
          ...(signal ? { signal } : {}),
          waitUntilReachable: input.keepTrying !== false,
          onText: (contentDelta) => input.onModelDelta?.({ messageId, contentDelta }),
          onReachable: (reachable) => input.onSessionEvent?.({ kind: A2A_UNREACHABLE_STATUS, state: reachable ? 'back' : 'waiting' }),
        });
        const result = await observeSdkRequest(input,
          { adapter: 'a2a', operation: 'a2a.message', request: { agent: peer.name, address: peer.endpointUrl }, wireMessages: input.messages },
          () => chat.answer());
        return { ...result, leftOut: [...outside.leftOut, ...chat.refused] };
      });
      const message: FlujoChatMessage = {
        id: messageId,
        timestamp: createRecordedAt()(),
        role: 'assistant',
        content: answer,
        ...(files?.length ? { media: files.map(asMedia) } : {}),
        ...(leftOut.length ? { filesLeftOut: leftOut } : {}),
      };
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
