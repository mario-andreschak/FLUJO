import { randomUUID } from 'node:crypto';
import { StorageKey } from '@/shared/types/storage';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { SharedState } from '@/backend/execution/flow/types';
import {
  PERMISSION_ANSWERS,
  type AgentCapability,
  type AgentPermissionsView,
  type AgentPermissionView,
  type ScreenUnavailable,
} from '@/shared/agentPermissions';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { getExposureMode } from '@/utils/http/exposureMode';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { mayStartHostProgram } from '@/backend/services/accounts/hostAccess';
import { calledFromOutside } from '@/backend/services/accounts/outsideCaller';
import { linkedMachineCaller } from '@/backend/services/fleet/fleetCaller';
import { registerPendingQuestion } from '@/backend/services/questionRegistry';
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

export async function setAgentPermission(capability: AgentCapability, permission: Permission): Promise<void> {
  await saveItem(StorageKey.AGENT_PERMISSIONS, { ...await readPermissions(), [capability]: permission });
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

const declinedRuns = new WeakMap<SharedState, Map<AgentCapability, string | undefined>>();
const openQuestions = new WeakMap<SharedState, Map<AgentCapability, Promise<Verdict>>>();

async function ask(capability: AgentCapability, state: SharedState, chatId: string, agent: string): Promise<Verdict> {
  const questionId = randomUUID();
  const questions = [{
    prompt: QUESTIONS[capability], options: Object.values(PERMISSION_ANSWERS), custom: false, permission: capability,
  }];
  const node = state.currentNodeId ? { nodeId: state.currentNodeId } : undefined;
  const pending = registerPendingQuestion(chatId, questionId, questions, undefined, { node });
  executionEventBus.emitterFor(chatId)({ type: 'run:awaiting_question', node, questionId, questions });
  const resolution = await pending;
  const answer = resolution.action === 'answer' ? resolution.answers[0]?.[0] : undefined;
  if (answer !== PERMISSION_ANSWERS.agent && answer !== PERMISSION_ANSWERS.everyone) {
    declinedRuns.set(state, (declinedRuns.get(state) ?? new Map()).set(capability, state.logicalRunId));
    return 'declined';
  }
  const { agents } = (await readPermissions())[capability];
  await setAgentPermission(capability, {
    everyone: answer === PERMISSION_ANSWERS.everyone,
    agents: answer === PERMISSION_ANSWERS.agent ? [...new Set([...agents, agent])] : agents,
  });
  return 'allowed';
}

/** Asks the person in the chat once, however many calls wait for the answer. */
async function askPerson(capability: AgentCapability, conversationId: string | undefined): Promise<Verdict> {
  const { FlowExecutor } = await import('@/backend/execution/flow/FlowExecutor');
  const state = conversationId ? FlowExecutor.conversationStates.get(conversationId) : undefined;
  const chatId = state?.approvalConversationId ?? conversationId;
  const chat = chatId ? FlowExecutor.conversationStates.get(chatId) : undefined;
  if (!state?.flowId || !chatId || !chat || chat.unattended) return 'nobody-to-ask';
  if (declinedRuns.get(state)?.has(capability) && declinedRuns.get(state)?.get(capability) === state.logicalRunId) return 'declined';
  if (!await mayStartHostProgram()) return 'not-permitted';
  const open = openQuestions.get(state) ?? new Map<AgentCapability, Promise<Verdict>>();
  openQuestions.set(state, open);
  const question = open.get(capability)
    ?? ask(capability, state, chatId, state.flowId).finally(() => open.delete(capability));
  open.set(capability, question);
  return question;
}

async function agentOf(conversationId: string | undefined): Promise<string | undefined> {
  if (!conversationId) return undefined;
  const { FlowExecutor } = await import('@/backend/execution/flow/FlowExecutor');
  return FlowExecutor.conversationStates.get(conversationId)?.flowId;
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

/** Null when the agent may go on, otherwise the reason it may not. */
export async function permissionRefusal(capability: AgentCapability, conversationId: string | undefined): Promise<string | null> {
  const fixed = administratorChoice(capability);
  if (fixed) return fixed === 'on' ? null : 'The administrator turned the browser off for this FLUJO.';
  if (capability === 'screen') {
    if (calledFromOutside() || linkedMachineCaller()) return SCREEN_REFUSALS['reachable-from-outside'];
    const unavailable = screenUnavailable();
    if (unavailable) return SCREEN_REFUSALS[unavailable];
  }
  const permission = (await readPermissions())[capability];
  const agent = await agentOf(conversationId);
  if (agent && (permission.everyone || permission.agents.includes(agent))) return null;
  if (capability === 'browser' && permission.everyone) return null;
  const verdict = await askPerson(capability, conversationId);
  return verdict === 'allowed' ? null : REFUSALS[verdict];
}

/**
 * An agent's step needs the browser, but the browser app is turned off: the person can turn it on right there.
 * 'unavailable' means nobody could be asked, so the step reports the app as turned off.
 */
export async function offerBrowser(config: MCPServerConfig | undefined, conversationId: string | undefined): Promise<'on' | 'declined' | 'unavailable'> {
  if (!config?.disabled || !isShippedBrowser(config) || administratorChoice('browser') === 'off') return 'unavailable';
  const verdict = await askPerson('browser', conversationId);
  if (verdict === 'declined') return 'declined';
  if (verdict !== 'allowed') return 'unavailable';
  const { mcpService } = await import('@/backend/services/mcp');
  await mcpService.updateServerConfig(config.name, { disabled: false });
  return 'on';
}
