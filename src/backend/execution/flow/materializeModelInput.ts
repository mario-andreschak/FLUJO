import OpenAI from 'openai';
import type { FlujoChatMessage, McpAppModelContextMap } from '@/shared/types/chat';
import type { McpLoadedSkill } from '@/shared/types/mcp';
import { withMcpAppModelContext } from '@/backend/mcpApps/modelContext';
import { withMcpSkillModelContext } from '@/backend/services/mcp/skillModelContext';
import {
  buildNodeContext,
  collapseNodeOutputs,
  deriveModelInputView,
  scopeMessagesForInput,
  toApiMessages,
} from './buildNodeContext';
import { keepMessage } from './conversationMessages';
import { withoutDisabledMessages } from './disabledMessages';
import type { ModelInputSnapshot } from './types';

export interface ModelInputMaterializationBaseArgs {
  canonicalMessages: readonly FlujoChatMessage[];
  systemMessage: FlujoChatMessage;
  collapsedNodeIds?: ReadonlySet<string>;
}

export interface ModelInputMaterializationBase {
  threaded: FlujoChatMessage[];
  folded: FlujoChatMessage[];
}

export interface FinalizeModelInputMaterializationArgs
  extends ModelInputMaterializationBase {
  systemContent: string | null;
  inputMode?: 'full-history' | 'latest-message' | 'isolated';
  isolatedPrompt?: string;
  /**
   * Content replacements resolved outside this pure pipeline. Execution may
   * perform resource reads/events before supplying them; preview supplies only
   * values from explicitly read-only resolvers.
   */
  wireContentByMessageId?: ReadonlyMap<string, FlujoChatMessage['content']>;
  mcpAppContexts?: McpAppModelContextMap;
  /** Verified, approved external Skill data for this turn only. */
  mcpSkills?: readonly McpLoadedSkill[];
  additionalWireMessages?: readonly FlujoChatMessage[];
  /** Messages of the chat that are not in `threaded`, because the step's checkpoint covers them or it does not see them. */
  leftOut?: number;
}

export interface ModelInputMaterialization {
  threaded: FlujoChatMessage[];
  folded: FlujoChatMessage[];
  scoped: FlujoChatMessage[];
  wireMessages: FlujoChatMessage[];
  providerMessages: OpenAI.ChatCompletionMessageParam[];
  snapshot: ModelInputSnapshot;
  wireChanged: boolean;
}

const mayHoldReference = (message: FlujoChatMessage): message is FlujoChatMessage & { content: string } =>
  message.role === 'user' && typeof message.content === 'string' && (message.content.includes('${') || message.content.includes('@'));

/** The messages with what the references of the person stand for. The same array when that changes nothing. */
export async function withResolvedReferences(
  messages: FlujoChatMessage[],
  resolve: (text: string) => Promise<string>,
): Promise<FlujoChatMessage[]> {
  const resolved = await Promise.all(messages.map((message): FlujoChatMessage | Promise<FlujoChatMessage> => (mayHoldReference(message)
    ? resolve(message.content).then(content => (content === message.content ? message : { ...message, content } as FlujoChatMessage))
    : message)));
  return resolved.some((message, index) => message !== messages[index]) ? resolved : messages;
}

/**
 * Start the immutable model-input pipeline with canonical, scope-local history.
 * Display-only nested projections are excluded by construction.
 */
export function prepareModelInputMaterialization(
  args: ModelInputMaterializationBaseArgs,
): ModelInputMaterializationBase {
  const canonical = args.canonicalMessages
    .filter(message => (message.depth ?? 0) === 0)
    .map(keepMessage);
  const threaded = buildNodeContext(canonical, keepMessage(args.systemMessage));
  const folded = collapseNodeOutputs(
    withoutDisabledMessages(threaded),
    args.collapsedNodeIds ?? new Set<string>(),
  );
  return { threaded, folded };
}

/**
 * Complete the immutable wire projection. This function never mutates canonical
 * history, SharedState, tools, logs, resources, provider sessions, or storage.
 */
export function finalizeModelInputMaterialization(
  args: FinalizeModelInputMaterializationArgs,
): ModelInputMaterialization {
  const folded = args.folded.map(message => {
    const replacement = message.id
      ? args.wireContentByMessageId?.get(message.id)
      : undefined;
    return replacement === undefined
      ? keepMessage(message)
      : { ...keepMessage(message), content: structuredClone(replacement) } as FlujoChatMessage;
  });

  const inputMode = args.inputMode ?? 'full-history';
  let scoped = scopeMessagesForInput(
    folded,
    inputMode,
    args.isolatedPrompt,
  );

  scoped = withMcpAppModelContext(scoped, args.mcpAppContexts);
  scoped = withMcpSkillModelContext(scoped, args.mcpSkills);
  if (args.additionalWireMessages?.length) {
    scoped = [
      ...scoped,
      ...args.additionalWireMessages.map(keepMessage),
    ];
  }

  const snapshot = deriveModelInputView({
    threaded: args.threaded,
    foldedView: folded,
    scopedView: scoped,
    systemContent: args.systemContent,
    inputMode,
    leftOut: args.leftOut,
  });
  const wireMessages = snapshot.wireMessages.map(keepMessage);

  return {
    threaded: args.threaded,
    folded,
    scoped,
    wireMessages,
    providerMessages: toApiMessages(wireMessages),
    snapshot,
    wireChanged:
      args.folded !== args.threaded
      || folded.length !== args.threaded.length
      || scoped.length !== args.threaded.length
      || Boolean(args.wireContentByMessageId?.size)
      || Boolean(args.mcpAppContexts && Object.keys(args.mcpAppContexts).length)
      || Boolean(args.mcpSkills?.length)
      || Boolean(args.additionalWireMessages?.length)
      || inputMode !== 'full-history',
  };
}

/** Convenience entry point for callers that need no asynchronous resolution. */
export function materializeModelInput(
  args: ModelInputMaterializationBaseArgs
    & Omit<FinalizeModelInputMaterializationArgs, keyof ModelInputMaterializationBase>,
): ModelInputMaterialization {
  const base = prepareModelInputMaterialization(args);
  return finalizeModelInputMaterialization({ ...args, ...base });
}
