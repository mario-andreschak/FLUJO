import { RUN_TOOL_SCRIPT_TOOL_NAME } from '@/backend/execution/flow/codeMode/codeModeTool';
import { decodeToolName, offeredToolName, type ToolNameMap } from '@/backend/execution/flow/handlers/toolNamespace';
import { CALL_TOOL_TOOL_NAME } from '@/backend/execution/flow/toolLoading/deferredTools';
import { openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { getHarnessExecution } from '@/backend/services/harness/executionScope';
import { isAskedFlujoTool } from '@/shared/flujoTools';
import type { ApprovalLevel, AskedCall, PermissionScope } from '@/shared/types/approval';
import { getWorkspaceDataDir } from '@/utils/workspace';
import { askedAutomation } from './askedAutomation';
import { chatPlaceOf } from './chatPlace';
import { nameOfThing } from './nameOfThing';
import { needsApproval, reachesOthers } from './needsApproval';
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
  // What counts for one chat ends with it. A run that is no chat of the person has nobody who could take it back.
  const isListed = !here.folder && chat !== undefined && (await openConversationIndex()).get(chat) !== undefined;
  const place: PermissionScope['place'] | undefined = here.folder ? { folder: here.folder } : isListed ? { chat } : undefined;
  const { permissions, atLeast } = await permissionsFor({ app, tool, place: place ?? { chat: '' } });
  const definition = permissions.length > 0 ? await definitionNow?.() : undefined;
  const { ask, question, isChanged, isDemanded } = await needsApproval(
    level, action, isForwarded ? { ...here, start: getWorkspaceDataDir() } : here, permissions, atLeast, definition,
  );
  if (!ask && !isStepRule) return undefined;
  const own = action.kind === 'flujo' && isAskedFlujoTool(tool) ? { own: tool, about: await nameOfThing(tool, action.args), ...await askedAutomation(tool, action.args) } : {};
  if (!ask || !question) return { tool, app, reason: 'step', ...own };
  const { reason, about, lost, lasting } = question;
  const asked: AskedCall = {
    tool,
    ...(app ? { app } : {}),
    reason: isDemanded && reason === 'every' ? 'computer' : isChanged && definition ? 'changed' : reason,
    ...(about ? { about } : {}),
    ...(lost ? { lost } : {}),
    ...own,
    ...(isDemanded && reason !== 'every' ? { isDemanded } : {}),
  };
  if (!lasting || !place || isStepRule) return asked;
  const isNow = definitionNow && (definition ?? await definitionNow());
  if (definitionNow && !isNow) return asked;
  return { ...asked, always: { ...(app ? { app } : {}), tool, reason, ...(lasting.only ? { only: lasting.only } : {}), place, ...(isNow ? { definition: isNow } : {}) } };
}

/** Whether a call as an AI wrote it may do something for somebody else. Of a script nobody can tell, so it counts as one that does. */
export async function mayReachOthers(
  { name, arguments: written }: { name: string; arguments: string }, run: AskingRun,
  /** Where a step without an AI made the call: it offers no tools. */
  madeTo?: { serverName: string; toolName: string },
): Promise<boolean> {
  if (name === RUN_TOOL_SCRIPT_TOOL_NAME) return true;
  const args = JSON.parse(written || '{}') as Record<string, unknown>;
  if (name === CALL_TOOL_TOOL_NAME && typeof args.name === 'string') {
    return mayReachOthers({ name: args.name, arguments: JSON.stringify(args.arguments ?? {}) }, run);
  }
  const known = madeTo ? { server: madeTo.serverName, tool: madeTo.toolName } : decodeToolName(offeredToolName(run.toolNameMap, name) ?? name, run.toolNameMap);
  const annotations = (known && 'annotations' in known && known.annotations) || {};
  if (annotations.readOnlyHint || annotations.openWorldHint === false) return false;
  const { action, isForwarded } = await actionOf({ name, args }, known ? { [name]: { ...known, annotations } } : undefined);
  const here = await chatPlaceOf(run.conversationId, run.rootConversationId);
  return reachesOthers(action, isForwarded ? { ...here, start: getWorkspaceDataDir() } : here);
}
