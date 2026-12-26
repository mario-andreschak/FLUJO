import { randomUUID } from 'node:crypto';
import { StorageKey } from '@/shared/types/storage';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { QuestionPrompt } from '@/shared/types/execution/events';
import type { SharedState } from '@/backend/execution/flow/types';
import {
  PERMISSION_ANSWERS,
  type AgentCapability,
  type AgentPermissionsView,
  type AgentPermissionView,
  type ScreenUnavailable,
} from '@/shared/agentPermissions';
import { mayUseTool } from '@/shared/utils/enabledTools';
import { abortable } from '@/utils/abortable';
import type { FlowShape } from '@/utils/shared/flowApproval';
import { loadItem, runInWriteChain, saveItem } from '@/utils/storage/backend';
import { getExposureMode } from '@/utils/http/exposureMode';
import { isParkAbortSignal } from '@/backend/execution/flow/cancellation';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { askQuestions, isAllowed } from '@/backend/execution/flow/handlers/runQuestionTool';
import { askingChatOf } from '@/backend/execution/flow/pendingInputs';
import { mayStartHostProgram } from '@/backend/services/accounts/hostAccess';
import { calledFromAnotherComputer } from '@/backend/services/accounts/outsideCaller';
import { isBuiltInFlujoServer, linkedMachineCaller } from '@/backend/services/fleet/fleetCaller';
import { getHarnessExecution } from '@/backend/services/harness/executionScope';
import { toolCallOfRun } from '@/backend/services/mcp/toolCallsInFlight';
import {
  declinePendingQuestion,
  listAllPendingQuestions,
  resolvePendingQuestion,
  type QuestionResolution,
} from '@/backend/services/questionRegistry';
import { shippedDescriptorForConfig } from '@/backend/services/mcp/shippedServers';
import { hasInteractiveDesktopSession, systemScreenshotEnabled } from '@/backend/services/mcp/systemScreenshot';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';

interface Permission { everyone: boolean; agents: string[] }
type Permissions = Record<AgentCapability, Permission>;

const QUESTIONS: Record<AgentCapability, string> = {
  browser: 'This agent wants to use a browser on this computer.',
  screen: 'This agent wants to take pictures of your screen. The AI then sees everything on it, other windows too, and the pictures go to the provider of the AI.',
};

async function readPermissions(): Promise<Permissions> {
  const stored = await loadItem<Partial<Permissions> | null>(StorageKey.AGENT_PERMISSIONS, null);
  return {
    browser: stored?.browser ?? { everyone: true, agents: [] },
    screen: stored?.screen ?? { everyone: false, agents: [] },
  };
}

/** Reads and saves in one turn, so choices made at the same time all count. */
async function changePermission(capability: AgentCapability, change: (now: Permission) => Permission): Promise<void> {
  const next = await runInWriteChain('agent-permissions', async () => {
    const permissions = await readPermissions();
    const changed = change(permissions[capability]);
    await saveItem(StorageKey.AGENT_PERMISSIONS, { ...permissions, [capability]: changed });
    return changed;
  });
  if (next.everyone) allowWaitingQuestions(capability);
}

/** Every agent is allowed now, so the other chats that still ask go on by themselves. */
function allowWaitingQuestions(capability: AgentCapability): void {
  for (const { conversationId, questionId, questions } of listAllPendingQuestions()) {
    if (questions[0].permission === capability) {
      resolvePendingQuestion(conversationId, questionId, [[PERMISSION_ANSWERS.everyone]]);
    }
  }
}

export async function setAgentPermission(capability: AgentCapability, permission: Permission): Promise<void> {
  await changePermission(capability, () => permission);
}

/** What was decided where FLUJO is started; it wins over every choice in the app. */
export function administratorChoice(capability: AgentCapability): 'on' | 'off' | undefined {
  if (capability === 'screen') return systemScreenshotEnabled() ? 'on' : undefined;
  const value = process.env.FLUJO_BROWSER_ENABLED?.trim();
  if (!value) return undefined;
  return /^(0|false|no|off)$/i.test(value) ? 'off' : 'on';
}

/** Pictures of the screen are for the person sitting at it, never for a FLUJO others can reach. */
export function screenUnavailable(): ScreenUnavailable | undefined {
  const reachable = getExposureMode() !== 'localhost' || isWorkerMode()
    || [process.env.FLUJO_OWNER_GATE_TOKEN, process.env.FLUJO_MCP_APP_HOST_ORIGINS, process.env.FLUJO_MCP_APP_SANDBOX_PUBLIC_URL]
      .some(value => value?.trim());
  if (reachable) return 'reachable-from-outside';
  return hasInteractiveDesktopSession() ? undefined : 'no-screen';
}

export async function agentPermissionsView(): Promise<AgentPermissionsView> {
  const { flowService } = await import('@/backend/services/flow');
  const [permissions, flows] = await Promise.all([readPermissions(), flowService.loadFlows()]);
  const view = (capability: AgentCapability): AgentPermissionView => ({
    everyone: permissions[capability].everyone,
    agents: permissions[capability].agents.flatMap(id => {
      const flow = flows.find(candidate => candidate.id === id);
      return flow ? [{ id, name: flow.name }] : [];
    }),
    setByAdministrator: administratorChoice(capability),
  });
  return { browser: view('browser'), screen: { ...view('screen'), unavailable: screenUnavailable() } };
}

export function isShippedBrowser(config: MCPServerConfig | null | undefined): boolean {
  return Boolean(config && config.transport === 'stdio' && shippedDescriptorForConfig(config)?.packageDirectory === 'browser');
}

type Verdict = 'allowed' | 'declined' | 'nobody-to-ask' | 'not-permitted';

interface OpenQuestion { verdict: Promise<Verdict>; callers: number; close: (signal?: AbortSignal) => void }

const openQuestions = new WeakMap<SharedState, Map<AgentCapability, OpenQuestion>>();

/** The browser app may be turned off while an agent needs it: a yes turns it on. */
async function turnOnBrowser(): Promise<void> {
  const { mcpService } = await import('@/backend/services/mcp');
  const configs = await mcpService.loadServerConfigs();
  for (const { name } of Array.isArray(configs) ? configs.filter((config) => config.disabled && isShippedBrowser(config)) : []) {
    await mcpService.updateServerConfig(name, { disabled: false });
  }
}

/**
 * Keeps what the person said to an agent of this chat. With `everyoneBefore`, every agent was allowed already when
 * the question came (its app was turned off), so "for this agent" then means no other one.
 */
export async function takePermissionAnswer(
  question: QuestionPrompt & { permission: AgentCapability }, state: SharedState, resolution: QuestionResolution, everyoneBefore?: boolean,
): Promise<'allowed' | 'declined'> {
  const { permission: capability } = question;
  if (!isAllowed(question, resolution)) {
    if (resolution.action !== 'cancel') state.declinedPermissions = { ...state.declinedPermissions, [capability]: state.logicalRunId };
    return 'declined';
  }
  const everyone = resolution.action === 'answer' && resolution.answers[0][0] === PERMISSION_ANSWERS.everyone;
  await changePermission(capability, (now) => everyone ? { ...now, everyone } : {
    everyone: now.everyone && !everyoneBefore, agents: [...new Set([...now.agents, ...(state.flowId ? [state.flowId] : [])])],
  });
  if (capability === 'browser') await turnOnBrowser();
  return 'allowed';
}

function ask(capability: AgentCapability, state: SharedState, conversationId: string, everyoneBefore: boolean): OpenQuestion {
  const questionId = randomUUID();
  const run = new AbortController();
  const question = { prompt: QUESTIONS[capability], options: Object.values(PERMISSION_ANSWERS), custom: false, permission: capability };
  const verdict = askQuestions([question], {
    conversationId, questionId, signal: run.signal, toolCallId: toolCallOfRun()?.toolCallId, emit: executionEventBus.emitterFor(conversationId),
    ...(state.currentNodeId ? { node: { nodeId: state.currentNodeId } } : {}),
  }).then((resolution) => takePermissionAnswer(question, state, resolution, everyoneBefore));
  const close = (signal?: AbortSignal) => {
    if (isParkAbortSignal(signal)) run.abort(signal!.reason);
    else declinePendingQuestion(conversationId, questionId, 'cancel');
  };
  return { verdict, callers: 0, close };
}

/**
 * Asks the person once, however many calls wait for the answer, and until no call waits any more. The question is
 * saved with the chat, so it waits as long as the person needs, also when nobody watches the run or FLUJO restarts.
 */
async function askPerson(capability: AgentCapability, conversationId: string | undefined, signal: AbortSignal | undefined): Promise<Verdict> {
  const state = conversationId ? getConversationStates().get(conversationId) : undefined;
  const chatId = askingChatOf(state);
  if (!state?.flowId || !chatId || getHarnessExecution()) return 'nobody-to-ask';
  const { declinedPermissions, logicalRunId } = state;
  if (declinedPermissions && capability in declinedPermissions && declinedPermissions[capability] === logicalRunId) return 'declined';
  if (!await mayStartHostProgram()) return 'not-permitted';
  const { everyone } = (await readPermissions())[capability];
  signal?.throwIfAborted();
  const open = openQuestions.get(state) ?? new Map<AgentCapability, OpenQuestion>();
  openQuestions.set(state, open);
  const question = open.get(capability) ?? ask(capability, state, chatId, everyone);
  open.set(capability, question);
  question.callers += 1;
  const goOn = toolCallOfRun()?.pauseLimit?.();
  try {
    const verdict = await abortable(question.verdict, signal);
    signal?.throwIfAborted();
    return verdict;
  } finally {
    goOn?.();
    question.callers -= 1;
    if (!question.callers) {
      if (open.get(capability) === question) open.delete(capability);
      question.close(signal);
    }
  }
}

async function agentOf(conversationId: string | undefined): Promise<string | undefined> {
  if (!conversationId) return undefined;
  return getConversationStates().get(conversationId)?.flowId;
}

const REFUSALS: Record<Exclude<Verdict, 'allowed'>, string> = {
  declined: 'The person said "Not now". Go on without it and do not ask again in this run.',
  'nobody-to-ask': 'Nobody is here to allow it. The person can allow it for every agent on the "Connected apps" page, under "On this computer", or in a chat with this agent.',
  'not-permitted': 'This person may not allow programs on this computer. An admin can allow it on the "Connected apps" page.',
};

const SCREEN_REFUSALS: Record<ScreenUnavailable, string> = {
  'no-screen': 'This machine has no screen FLUJO can see.',
  'reachable-from-outside': 'Pictures of the screen are off because this FLUJO can be reached from other computers.',
};

/** Null when the agent may go on, otherwise the reason it may not. Rejects when the call is stopped while the person is asked. */
export async function permissionRefusal(
  capability: AgentCapability, conversationId: string | undefined, signal?: AbortSignal,
): Promise<string | null> {
  const fixed = administratorChoice(capability);
  if (fixed) return fixed === 'on' ? null : 'The administrator turned the browser off for this FLUJO.';
  if (capability === 'screen') {
    if (calledFromAnotherComputer() || linkedMachineCaller()) return SCREEN_REFUSALS['reachable-from-outside'];
    const unavailable = screenUnavailable();
    if (unavailable) return SCREEN_REFUSALS[unavailable];
  }
  const permission = (await readPermissions())[capability];
  const agent = await agentOf(conversationId);
  if (agent && (permission.everyone || permission.agents.includes(agent))) return null;
  if (capability === 'browser' && permission.everyone) return null;
  const verdict = await askPerson(capability, conversationId, signal);
  return verdict === 'allowed' ? null : REFUSALS[verdict];
}

/** Tells which agents have to ask before they use the browser: they reach it, and nobody allowed it to them yet. */
export async function asksForBrowser(): Promise<(flow: FlowShape) => boolean> {
  const { everyone, agents } = (await readPermissions()).browser;
  if (everyone || administratorChoice('browser')) return () => false;
  const { mcpService } = await import('@/backend/services/mcp');
  const configs = await mcpService.loadServerConfigs();
  const apps = new Map((Array.isArray(configs) ? configs : []).map((config) => [config.name, config]));
  return (flow) => !agents.includes(flow?.id ?? '') && (flow?.nodes ?? []).some(({ type, data }) => {
    if (type !== 'mcp') return false;
    const { boundServer, enabledTools } = (data?.properties ?? {}) as { boundServer?: string; enabledTools?: unknown };
    const app = apps.get(boundServer ?? '');
    return isShippedBrowser(app) || (isBuiltInFlujoServer(app ?? null) && mayUseTool(enabledTools, 'call_mcp_tool'));
  });
}

/**
 * An agent's step needs the browser, but the browser app is turned off: the person can turn it on right there.
 * 'unavailable' means nobody could be asked, so the step reports the app as turned off.
 */
export async function offerBrowser(
  config: MCPServerConfig | undefined, conversationId: string | undefined, signal?: AbortSignal,
): Promise<'on' | 'declined' | 'unavailable'> {
  if (!config?.disabled || !isShippedBrowser(config) || administratorChoice('browser') === 'off') return 'unavailable';
  const verdict = await askPerson('browser', conversationId, signal);
  if (verdict === 'declined') return 'declined';
  if (verdict !== 'allowed') return 'unavailable';
  return 'on';
}
