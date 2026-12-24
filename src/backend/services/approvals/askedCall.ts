import { decodeToolName, type ToolNameMap } from '@/backend/execution/flow/handlers/toolNamespace';
import { getHarnessExecution } from '@/backend/services/harness/executionScope';
import type { ApprovalLevel, AskedCall, PermissionScope } from '@/shared/types/approval';
import { getWorkspaceDataDir } from '@/utils/workspace';
import { chatPlaceOf } from './chatPlace';
import { needsApproval } from './needsApproval';
import { asksAtLeast, permissionsFor } from './permissions';
import { actionOf, type KnownAction, type MadeCall } from './toolAction';

/** The run that makes a call. */
export interface AskingRun {
  conversationId?: string;
  /** The chat the person sees: a helper asks there, at the level of that chat. */
  approvalConversationId?: string;
  rootConversationId?: string;
  toolNameMap?: ToolNameMap;
}

/** What to ask the person before this call runs. Nothing: it may run. */
export async function askedAbout(call: MadeCall, level: ApprovalLevel, run: AskingRun): Promise<AskedCall | undefined> {
  return askedAboutAction(() => actionOf(call, run.toolNameMap), level, run, decodeToolName(call.name, run.toolNameMap)?.requiresApproval);
}

/** The same for what FLUJO does for a chat without a call of an AI. `isStepRule`: a step of the agent always asks about it. */
export async function askedAboutAction(
  known: () => Promise<KnownAction>, level: ApprovalLevel, run: AskingRun, isStepRule = false,
): Promise<AskedCall | undefined> {
  // A test run has nobody to ask, and none of its tools reach anything outside it.
  if (getHarnessExecution() || (!isStepRule && level === 'never' && await asksAtLeast() === 'never')) return undefined;
  const { action, isForwarded, definitionNow } = await known();
  const { tool, app } = action;
  const here = await chatPlaceOf(run.conversationId, run.rootConversationId);
  const chat = run.approvalConversationId ?? run.conversationId;
  const [folder] = here.folders;
  const place: PermissionScope['place'] | undefined = folder ? { folder } : chat ? { chat } : undefined;
  const { permissions, atLeast } = await permissionsFor({ app, tool, place: place ?? { chat: '' } });
  const definition = permissions.length > 0 ? await definitionNow?.() : undefined;
  const { ask, question, isChanged } = await needsApproval(
    level, action, isForwarded ? { ...here, start: getWorkspaceDataDir() } : here,
    permissions.map((given) => ({ ...given, definitionNow: definition })), atLeast,
  );
  if (!ask || !question) return isStepRule ? { tool, app, reason: 'step' } : undefined;
  const { reason, about, lasting } = question;
  const asked: AskedCall = { tool, ...(app ? { app } : {}), reason: isChanged && definition ? 'changed' : reason, ...(about ? { about } : {}) };
  if (!lasting || !place || isStepRule) return asked;
  const isNow = definitionNow && (definition ?? await definitionNow());
  if (definitionNow && !isNow) return asked;
  return { ...asked, always: { ...(app ? { app } : {}), tool, reason, ...(lasting.only ? { only: lasting.only } : {}), place, ...(isNow ? { definition: isNow } : {}) } };
}
