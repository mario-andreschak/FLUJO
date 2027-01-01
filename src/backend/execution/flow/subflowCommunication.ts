import { createHash, randomUUID } from 'crypto';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { SubflowTaskRecord } from '@/shared/types/subflowTasks';
import { getTask, listTasks } from '@/backend/services/subflowTasks';
import { taskTiming, type TaskTiming } from '@/backend/services/subflowTasks/timing';
import { agentOfChat } from '@/backend/execution/flow/chatSetup/agentOfChat';
import { continueWorkOf } from '@/backend/services/accounts/context';
import { continueLinkedWork } from '@/backend/services/fleet/fleetCaller';
import { flowService } from '@/backend/services/flow';
import { listedPersonaName, personaNameOfState } from '@/backend/services/flow/listedAgents';
import { bindToCurrentWorkspace } from '@/utils/workspace';
import { FlowExecutor } from './FlowExecutor';
import { isCancelledByAncestry } from './cancellation';
import { goesOnByItself } from './chatDelivery';
import { writeToAgent, type AgentLetter } from './chatMessages';
import { commitFlowDurableMutation, assertFlowExecutionCurrent, rethrowFlowExecutionAuthorityError } from './executionAuthority';
import { loadConversationStateReadOnly } from './loadConversationState';
import { saveChats } from './pendingInputs';
import { resultForChat } from './stepToolResults';
import { enqueueSteeringMessage, peekSteeringMessages } from './steeringInbox';
import { agentMessageReceipts, trackAgentMessage } from './agentMessageReceipts';
import { settleHandedDownTodo, unfinishedItemsText } from './handedDownTodos';
import type { AgentMessageReceipt } from '@/shared/types/subflowTasks';
import type { SharedState, ToolDefinition } from './types';

const TOOL_NAMES = ['subflow_list', 'subflow_send_message', 'subflow_wait'] as const;
const ACTIVE = new Set(['running', 'awaiting_tool_approval', 'paused_debug']);
const TERMINAL_TASKS = new Set(['completed', 'failed', 'cancelled']);

export function isSubflowCommunicationTool(name: string): boolean {
  return (TOOL_NAMES as readonly string[]).includes(name);
}

export function buildSubflowCommunicationTools(): ToolDefinition[] {
  return [
    {
      name: 'subflow_list',
      description: 'Discover your family: parent, children and siblings (helpers included), with names, conversation IDs, task IDs, status and whether your last message to each was delivered.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
      name: 'subflow_send_message',
      description: 'Send an update, question, or instruction to "parent", a child or sibling (name, conversation ID or task ID), or "family" (every running member; write @name to point at one). Arrives at the recipient\'s next safe model boundary; subflow_list shows when (delivered is not answered). Children can reply without ending their work. An ended one goes on, its answer reaches your chat; a stopped one is refused. Synchronous calls hold the parent until the child returns: for an exchange use start_subflow_*.',
      inputSchema: {
        type: 'object', properties: {
          target: { type: 'string', minLength: 1 },
          message: { type: 'string', minLength: 1, maxLength: 32000 },
        }, required: ['target', 'message'], additionalProperties: false,
      },
    },
    {
      name: 'subflow_wait',
      description: 'Wait for an incoming agent message or for a selected child to finish (up to 60 seconds). The tool returns before the message is folded into your context. Omit target to watch all children and incoming messages; use "parent" to wait for a parent reply. Use while background children work instead of ending your turn or repeatedly polling; on timeout continue independent work or wait again.',
      inputSchema: {
        type: 'object', properties: {
          target: { type: 'string', description: 'Optional parent, or a child or sibling by name or ID.' },
          timeoutMs: { type: 'number', minimum: 0, maximum: 60000, description: 'Defaults to 30000.' },
        }, additionalProperties: false,
      },
    },
  ];
}

interface AgentRef extends Partial<TaskTiming> {
  conversationId: string;
  relation: 'parent' | 'child' | 'sibling';
  name?: string;
  status: string;
  taskId?: string;
  /** For example "waiting for a free place" (#1706). */
  statusMessage?: string;
  replyAvailability?: 'while_running' | 'after_child_returns';
  /** Your latest message to this agent and whether it reached it (#1706). */
  lastMessage?: AgentMessageReceipt;
}

function parentId(state: SharedState): string | undefined {
  return state.parentRunId ?? state.parentConversationId;
}

function nameOf(state: SharedState | undefined): string | undefined {
  const personaId = state?.personaAttribution?.personaId ?? state?.personaTargetId;
  if (personaId) return listedPersonaName(personaId) ?? state?.personaInstructionContext?.personaName;
  return state?.flowSnapshot?.name ?? state?.title ?? state?.flowId;
}

/** The saved agent's own name, so agents can call a child or sibling "editor" (#1706); best effort. */
async function agentName(flowId: string | undefined, state?: SharedState): Promise<string | undefined> {
  const personaName = await personaNameOfState(state);
  if (personaName) return personaName;
  if (state?.flowSnapshot?.name) return state.flowSnapshot.name;
  if (!flowId) return undefined;
  try { return (await flowService.getFlow(flowId))?.name ?? undefined; } catch { return undefined; }
}

async function familyOf(conversationId: string, state: SharedState): Promise<AgentRef[]> {
  const family = new Map<string, AgentRef>();
  const states = FlowExecutor.conversationStates;
  const parent = parentId(state);
  if (parent && (!state.parentLogicalRunId || states.get(parent)?.logicalRunId === state.parentLogicalRunId)) {
    const live = states.get(parent);
    const background = (await listTasks({ conversationId: parent, recent: true }))
      .some(task => task.childConversationId === conversationId && task.status === 'working'
        && (!task.originLogicalRunId || task.originLogicalRunId === live?.logicalRunId));
    family.set(parent, { conversationId: parent, relation: 'parent', name: nameOf(live), status: live?.status ?? 'unavailable',
      replyAvailability: background ? 'while_running' : 'after_child_returns' });
  }
  for (const [id, child] of states) {
    if (parentId(child) !== conversationId || (child.parentLogicalRunId && child.parentLogicalRunId !== state.logicalRunId)) continue;
    family.set(id, { conversationId: id, relation: 'child', name: await agentName(child.flowId, child) ?? nameOf(child), status: child.status ?? 'unavailable' });
  }
  // Siblings (#1706): the other children of my parent, live ones and background tasks (helpers included).
  if (parent) {
    const parentState = states.get(parent);
    for (const [id, other] of states) {
      if (id === conversationId || family.has(id) || parentId(other) !== parent) continue;
      if (other.parentLogicalRunId && parentState?.logicalRunId && other.parentLogicalRunId !== parentState.logicalRunId) continue;
      family.set(id, { conversationId: id, relation: 'sibling', name: await agentName(other.flowId, other) ?? nameOf(other), status: other.status ?? 'unavailable' });
    }
    for (const task of await listTasks({ conversationId: parent, recent: true })) {
      if (task.childConversationId === conversationId || (task.originLogicalRunId && parentState?.logicalRunId && task.originLogicalRunId !== parentState.logicalRunId)) continue;
      const live = states.get(task.childConversationId);
      family.set(task.childConversationId, {
        conversationId: task.childConversationId, relation: 'sibling', taskId: task.taskId,
        name: task.helper?.label ?? task.flowName ?? await agentName(task.flowId, live) ?? nameOf(live) ?? task.flowId,
        status: statusOf(task, live),
      });
    }
  }
  for (const task of await listTasks({ conversationId, recent: true })) {
    // Do not adopt an earlier logical run's background work into a fresh run.
    if (task.originLogicalRunId && task.originLogicalRunId !== state.logicalRunId) continue;
    const live = states.get(task.childConversationId);
    family.set(task.childConversationId, {
      conversationId: task.childConversationId, relation: 'child', taskId: task.taskId,
      name: task.helper?.label ?? task.flowName ?? await agentName(task.flowId, live) ?? nameOf(live) ?? task.flowId,
      status: statusOf(task, live),
      ...taskTiming(task),
      ...(task.status === 'working' && task.statusMessage ? { statusMessage: task.statusMessage } : {}),
    });
  }
  return [...family.values()];
}

async function resolveRecipient(conversationId: string, state: SharedState, target: string): Promise<AgentRef | undefined | { ambiguous: AgentRef[] }> {
  const family = await familyOf(conversationId, state);
  if (target === 'parent') return family.find(agent => agent.relation === 'parent');
  const exact = family.find(agent => agent.conversationId === target || agent.taskId === target);
  if (exact) return exact;
  // By name, as agents call each other ("researcher", "@writer").
  const name = target.replace(/^@/, '').trim().toLowerCase();
  const named = family.filter(agent => agent.name?.trim().toLowerCase() === name);
  return named.length === 1 ? named[0] : named.length > 1 ? { ambiguous: named } : undefined;
}

/** The names a message points at with @name, matched against the family. */
function mentionsIn(content: string, family: AgentRef[]): Set<string> {
  const words = new Set([...content.matchAll(/(?:^|[^\w.-])@([\w.-]+)/g)].map(match => match[1].toLowerCase()));
  return new Set(family.filter(agent => agent.name && words.has(agent.name.trim().toLowerCase().replace(/\s+/g, ''))).map(agent => agent.conversationId));
}

/** A helper whose task has ended may work again, on a message it got afterwards. */
function statusOf(task: SubflowTaskRecord, live: SharedState | undefined): string {
  if (!TERMINAL_TASKS.has(task.status)) return live?.status ?? task.status;
  return goesOnByItself(task.childConversationId) ? 'working' : task.status;
}

const isRunningConversation = (id: string): boolean => {
  const live = FlowExecutor.conversationStates.get(id);
  return Boolean(live && !live.isCancelled && ACTIVE.has(live.status ?? ''));
};

function makeMessage(senderId: string, recipientId: string, sender: SharedState | undefined, content: string, kind: 'message' | 'completion', id: string = randomUUID(), options: { family?: boolean; mentioned?: boolean } = {}): FlujoChatMessage & AgentLetter {
  const senderName = nameOf(sender);
  const to = options.family ? ` to the family${options.mentioned ? ', mentioning you' : ''}` : options.mentioned ? ', mentioning you' : '';
  return {
    id, role: 'user', timestamp: Date.now(), injected: true,
    content: `[Agent ${kind === 'completion' ? 'result' : 'message'} from ${senderName ?? senderId} (${senderId})${to}]\n${content}`,
    agentMessage: {
      senderConversationId: senderId, senderName, recipientConversationId: recipientId, kind,
      ...(options.family ? { toFamily: true } : {}),
      ...(options.mentioned ? { mentioned: true } : {}),
    },
  };
}

/** Terminal notifications use the same safe-boundary delivery as progress updates. */
export async function publishSubflowCompletion(task: SubflowTaskRecord): Promise<void> {
  const messageId = `subflow-result-${task.taskId}`;
  const parent = FlowExecutor.conversationStates.get(task.originConversationId);
  if (parent && ACTIVE.has(parent.status ?? '')) {
    if (parent.isCancelled) return;
    if (task.originLogicalRunId && task.originLogicalRunId !== parent.logicalRunId) return;
    const isDelivered = () => parent.messages.some(message => message.id === messageId);
    if (isDelivered()) return;
    const result = await resultForChat(parent, task.originConversationId, messageId, task.error ?? task.outputText ?? '');
    await commitFlowDurableMutation(parent, async () => {
      if (isDelivered()) return;
      const child = FlowExecutor.conversationStates.get(task.childConversationId);
      // Items of a handed-down checklist the child left open come back with its result (#1706).
      const unfinished = unfinishedItemsText(task.childConversationId, child?.todos);
      settleHandedDownTodo(task.originConversationId, task.childConversationId, child?.todos);
      const content = `Task ${task.taskId} ${task.status}.\n${result}` + (unfinished ? `\n${unfinished}` : '');
      enqueueSteeringMessage(task.originConversationId, makeMessage(task.childConversationId, task.originConversationId, child, content, 'completion', messageId));
    });
    return;
  }
  if (task.status === 'cancelled') return;
  const { chatThatListens } = await import('./bringResult');
  const { id, state: resting } = await chatThatListens(task.originConversationId);
  if (!resting || resting.ephemeral || resting.isCancelled || resting.recovery?.classification === 'cancelled') return;
  if (resting.messages.some(message => message.id === messageId)) return;
  const child = FlowExecutor.conversationStates.get(task.childConversationId)
    ?? await loadConversationStateReadOnly(task.childConversationId);
  const result = await resultForChat(resting, id, messageId, task.error ?? task.outputText ?? '');
  const unfinished = unfinishedItemsText(task.childConversationId, child?.todos);
  const content = `Task ${task.taskId} ${task.status}.\n${result}` + (unfinished ? `\n${unfinished}` : '');
  const work = child ?? resting;
  await continueWorkOf(work, () => continueLinkedWork(work, () =>
    writeToAgent(id, makeMessage(task.childConversationId, id, child ?? undefined, content, 'completion', messageId))));
}

/** A background helper that went on after a restart brings its result to its parent like any other. */
export async function publishHelperThatWentOn(conversationId: string): Promise<void> {
  const child = FlowExecutor.conversationStates.get(conversationId) ?? await loadConversationStateReadOnly(conversationId);
  const parentRunId = child?.parentRunId ?? child?.parentConversationId;
  if (!parentRunId) return;
  const parent = FlowExecutor.conversationStates.get(parentRunId) ?? await loadConversationStateReadOnly(parentRunId);
  const tasks = parent?.launchedTaskIds?.length
    ? await Promise.all(parent.launchedTaskIds.map(getTask))
    : await listTasks({ conversationId: parentRunId, recent: true });
  for (const task of tasks) {
    if (task?.childConversationId === conversationId && TERMINAL_TASKS.has(task.status) && task.helper?.deliverToParent !== false) {
      await publishSubflowCompletion(task);
    }
  }
}

/** Keep a finishing orchestrator available for its background workers' replies. */
export async function waitForActiveSubflows(state: SharedState, signal?: AbortSignal): Promise<boolean> {
  if (!state.conversationId || !state.launchedTaskIds?.length) return false;
  const logicalRunId = state.logicalRunId;
  let isSaved = false;
  while (!signal?.aborted && !isCancelledByAncestry(state.conversationId, FlowExecutor.conversationStates)) {
    await assertFlowExecutionCurrent(state);
    await state.executionAuthority?.pollRelatedInputs?.();
    if (peekSteeringMessages(state.conversationId).length) return true;
    const tasks = await Promise.all(state.launchedTaskIds.map(getTask));
    if (!tasks.some(task => task?.status === 'working' && task.originLogicalRunId === logicalRunId)) {
      // Catch completion notification queued as the terminal task was saved.
      for (const task of tasks) {
        if (task && TERMINAL_TASKS.has(task.status) && task.originLogicalRunId === logicalRunId
          && !state.messages.some(message => message.id === `subflow-result-${task.taskId}`)) {
          await publishSubflowCompletion(task);
        }
      }
      return peekSteeringMessages(state.conversationId).length > 0;
    }
    if (!isSaved) await saveChats([state]);
    isSaved = true;
    await new Promise<void>(resolve => setTimeout(resolve, 250));
  }
  return false;
}

/** A Finish node cannot answer a late worker question. Return to its launcher. */
export async function resumeSubflowOrchestrator(state: SharedState): Promise<void> {
  if (!state.subflowOrchestratorNodeId || state.currentNodeId === state.subflowOrchestratorNodeId) return;
  const flow = await agentOfChat(state);
  if (flow?.nodes.find(node => node.id === state.currentNodeId)?.type === 'finish'
    && flow.nodes.some(node => node.id === state.subflowOrchestratorNodeId && node.type === 'process')) {
    state.currentNodeId = state.subflowOrchestratorNodeId;
  }
}

export async function executeSubflowCommunicationTool(
  name: string,
  args: Record<string, unknown>,
  ctx: { conversationId?: string; toolCallId?: string; signal?: AbortSignal },
): Promise<{ success: boolean; data?: unknown; error?: string }> {
  const conversationId = ctx.conversationId;
  const state = conversationId ? FlowExecutor.conversationStates.get(conversationId) : undefined;
  if (!conversationId || !state || state.isCancelled || !ACTIVE.has(state.status ?? '')) {
    return { success: false, error: 'No active agent conversation.' };
  }
  try {
    await assertFlowExecutionCurrent(state);
    if (name === 'subflow_list') {
      const receipts = agentMessageReceipts(conversationId, id => isRunningConversation(id) || goesOnByItself(id));
      const agents = (await familyOf(conversationId, state)).map(agent => {
        const lastMessage = [...receipts].reverse().find(receipt => receipt.to === agent.conversationId);
        return lastMessage ? { ...agent, lastMessage } : agent;
      });
      return { success: true, data: { conversationId, agents } };
    }
    if (name === 'subflow_send_message') {
      const target = typeof args.target === 'string' ? args.target.trim() : '';
      const content = typeof args.message === 'string' ? args.message.trim() : '';
      if (!target || !content) return { success: false, error: 'Provide target and a non-empty message.' };
      const family = await familyOf(conversationId, state);
      const mentioned = mentionsIn(content, family);
      const baseId = ctx.toolCallId
        ? `agent-${createHash('sha256').update(`${conversationId}:${ctx.toolCallId}`).digest('hex')}`
        : randomUUID();
      const myTask = family.find(agent => agent.relation === 'parent')
        ? (await listTasks({ conversationId: parentId(state)!, recent: true })).find(task => task.childConversationId === conversationId)?.taskId
        : undefined;
      const track = (recipient: AgentRef, id: string, everyone: boolean): AgentMessageReceipt => trackAgentMessage({
        messageId: id, from: conversationId, to: recipient.conversationId, toName: recipient.name, audience: everyone ? 'family' : 'direct',
        taskIds: [recipient.taskId, myTask].filter((taskId): taskId is string => Boolean(taskId)),
      });
      /** Queue one message for one family member; undefined when that member is not running. */
      const deliver = async (recipient: AgentRef, id: string, everyone: boolean): Promise<AgentMessageReceipt | undefined> => {
        const live = FlowExecutor.conversationStates.get(recipient.conversationId);
        // A durable task can be queued while its runFlow initializes. Its exact
        // preallocated conversation ID is already authorized by the task owner.
        const startingTask = !live && recipient.taskId ? await getTask(recipient.taskId) : undefined;
        if (live?.isCancelled || (!live && startingTask?.status !== 'working') || (live && !ACTIVE.has(live.status ?? ''))) return undefined;
        // Parent and child can share a Persona authority. Check the recipient
        // before taking the sender's commit lock to avoid recursively taking it.
        if (live) await assertFlowExecutionCurrent(live);
        await commitFlowDurableMutation(state, async () => {
          if (live?.isCancelled || (live && !ACTIVE.has(live.status ?? ''))) throw new Error('Recipient stopped before delivery.');
          const alreadyFolded = live?.messages.some(message => message.id === id);
          if (!alreadyFolded) enqueueSteeringMessage(recipient.conversationId, makeMessage(conversationId, recipient.conversationId, state, content, 'message', id,
            { family: everyone, mentioned: mentioned.has(recipient.conversationId) }));
        });
        return track(recipient, id, everyone);
      };
      if (target.toLowerCase() === 'family') {
        const members = family.filter(agent => agent.conversationId !== conversationId);
        const receipts: AgentMessageReceipt[] = [];
        for (const member of members) {
          const receipt = await deliver(member, `${baseId}-${createHash('sha256').update(member.conversationId).digest('hex').slice(0, 12)}`, true);
          if (receipt) receipts.push(receipt);
        }
        if (!receipts.length) return { success: false, error: 'No one else in your family is running right now. No message was queued.' };
        return { success: true, data: { status: 'queued', audience: 'family', delivery: 'next_safe_boundary',
          recipients: receipts.map(receipt => ({ conversationId: receipt.to, name: receipt.toName, messageId: receipt.messageId, mentioned: mentioned.has(receipt.to) })),
          note: 'subflow_list shows "delivered" for each once it reached them.' } };
      }
      const recipient = await resolveRecipient(conversationId, state, target);
      if (recipient && 'ambiguous' in recipient) {
        return { success: false, error: `Several family members are called "${target}": ${recipient.ambiguous.map(agent => `${agent.name} (${agent.conversationId})`).join(', ')}. Use a conversation ID.` };
      }
      if (!recipient) return { success: false, error: 'Recipient is not in your family (parent, child or sibling) in this workspace. Use subflow_list to discover recipients, or "family" for everyone.' };
      const receipt = await deliver(recipient, baseId, false);
      if (!receipt) {
        const ended = FlowExecutor.conversationStates.get(recipient.conversationId) ?? await loadConversationStateReadOnly(recipient.conversationId);
        const wasStopped = recipient.status === 'cancelled' || ended?.isCancelled || ended?.recovery?.classification === 'cancelled';
        if (recipient.relation === 'parent' || wasStopped) {
          return { success: false, error: `Recipient is not running (status: ${recipient.status}). No message was queued.` };
        }
        track(recipient, baseId, false);
        const letter = makeMessage(conversationId, recipient.conversationId, state, content, 'message', baseId);
        await commitFlowDurableMutation(state, () => writeToAgent(recipient.conversationId, letter));
        return { success: true, data: { status: 'queued', messageId: baseId, recipientConversationId: recipient.conversationId, delivery: 'starts_again',
          note: 'This agent had ended. It goes on with your message, and its answer arrives in your chat as a message. subflow_wait waits for it.' } };
      }
      return { success: true, data: { status: 'queued', messageId: baseId, recipientConversationId: recipient.conversationId, delivery: 'next_safe_boundary',
        ...(mentioned.size ? { mentioned: [...mentioned] } : {}),
        ...(recipient.replyAvailability ? { replyAvailability: recipient.replyAvailability } : {}) } };
    }
    if (name === 'subflow_wait') {
      const target = typeof args.target === 'string' ? args.target.trim() : undefined;
      const found = target ? await resolveRecipient(conversationId, state, target) : undefined;
      if (found && 'ambiguous' in found) return { success: false, error: `Several family members are called "${target}". Use a conversation ID.` };
      const recipient = found;
      if (target && !recipient) return { success: false, error: 'Recipient is not in your family (parent, child or sibling) in this workspace.' };
      if (recipient?.replyAvailability === 'after_child_returns') {
        return { success: false, error: 'Your parent is waiting for this synchronous subflow to return. Send your update and continue or return your result; waiting here cannot get a reply. Use background subflows for an ongoing exchange.' };
      }
      const timeoutMs = typeof args.timeoutMs === 'number' && Number.isFinite(args.timeoutMs)
        ? Math.max(0, Math.min(60000, args.timeoutMs)) : 30000;
      const deadline = Date.now() + timeoutMs;
      const initialAgents = await familyOf(conversationId, state);
      const watching = initialAgents.filter(agent => recipient
        ? agent.conversationId === recipient.conversationId
        : agent.relation === 'child' && (ACTIVE.has(agent.status) || agent.status === 'working'));
      // A helper with no children of its own still hears from its parent and siblings while they run.
      const listening = recipient ? [] : initialAgents.filter(agent => agent.relation !== 'child'
        && (ACTIVE.has(agent.status) || agent.status === 'working') && agent.replyAvailability !== 'after_child_returns');
      // Poll only status; do not consume the inbox while the owning assistant
      // still has an unanswered tool call. runFlow/adapters own that boundary.
      while (true) {
        await assertFlowExecutionCurrent(state);
        if (ctx.signal?.aborted || state.executionAuthority?.signal.aborted || isCancelledByAncestry(conversationId, FlowExecutor.conversationStates)) return { success: false, error: 'Agent cancelled while waiting.' };
        const pending = peekSteeringMessages(conversationId);
        if (pending.length > 0) return { success: true, data: { reason: 'message', messageIds: pending.map(message => message.id) } };
        // Refresh only the selected records; scanning the workspace's complete
        // task history every 250 ms gets expensive for long-running installs.
        const agents = await Promise.all(watching.map(async agent => {
          const live = FlowExecutor.conversationStates.get(agent.conversationId);
          const task = agent.taskId ? await getTask(agent.taskId) : undefined;
          return { ...agent, status: task ? statusOf(task, live) : live?.status ?? 'unavailable' };
        }));
        if (agents.length === 0 && listening.length === 0) return { success: true, data: { reason: 'no_children', agents } };
        if (agents.some(agent => !ACTIVE.has(agent.status) && agent.status !== 'working')) return { success: true, data: { reason: 'completed', agents } };
        if (Date.now() >= deadline) return { success: true, data: { reason: 'timeout', agents } };
        await new Promise<void>(resolve => setTimeout(bindToCurrentWorkspace(resolve), Math.min(250, deadline - Date.now())));
      }
    }
    return { success: false, error: `Unknown subflow communication tool: ${name}` };
  } catch (error) {
    rethrowFlowExecutionAuthorityError(error);
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}
