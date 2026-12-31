/** An automation has the choices of a chat: who answers, with what, in which folder, and when it asks. */
import type { FlowRunInput } from '@/backend/execution/flow/runFlowContract';
import type { SharedState } from '@/backend/execution/flow/types';
import { forgetFolderOfChat, placeInFolder, setFolderOfChat } from '@/backend/services/projects/chatFolder';
import { chatFolderUse } from '@/backend/services/projects/projectAccess';
import { getChatProject } from '@/backend/services/projects/projectStore';
import { AutomationProblem, POLICY_OF_LEVEL, type PlannedExecution } from '@/shared/types/plannedExecution';
import { WorkspaceMutationError } from '@/utils/workspace';
import { loadRunRecords } from './runHistory';

export type ChosenForAutomation = Pick<PlannedExecution, 'flowId' | 'modelId' | 'given' | 'workFolder' | 'approvalPolicy'>;

/** What an automation takes over from the chat it is made in. Without `flowId` nobody answers there who gets work from an AI. */
export async function choicesOfChat(chat: SharedState): Promise<Omit<ChosenForAutomation, 'flowId'> & { flowId?: string }> {
  const { setupOfChat } = await import('@/backend/execution/flow/chatSetup/setupOfChat');
  const { answerer: { kind, id }, folder, level, instructions, apps, options } = await setupOfChat(chat.conversationId!, chat);
  const isAi = kind === 'ai' || kind === 'choice';
  const given = { ...(instructions ? { instructions } : {}), ...(apps.length > 0 ? { apps } : {}), ...(options ? { options } : {}) };
  return {
    ...(id && isAi ? { flowId: '', modelId: id } : id && (kind === 'agent' || kind === 'memory') ? { flowId: id } : {}),
    ...(Object.keys(given).length > 0 ? { given } : {}),
    workFolder: folder?.path ?? null,
    approvalPolicy: POLICY_OF_LEVEL[level],
  };
}

/** Who does this run, as the chat of the run will keep it. */
export async function whoRuns(
  { name, flowId, modelId, given }: PlannedExecution,
  conversationId: string,
): Promise<Pick<FlowRunInput, 'flowId' | 'flowDefinition' | 'modelOverrides' | 'chosen'>> {
  if (!modelId && !given) return { flowId };
  const [{ prepareSetup }, { ChatSetupError }, { emptyChat }, { modelService }, { standInModel }] = await Promise.all([
    import('@/backend/execution/flow/chatSetup/prepareSetup'),
    import('@/backend/execution/flow/chatSetup/types'),
    import('@/backend/execution/flow/chatSetup/createChat'),
    import('@/backend/services/model'),
    import('@/utils/shared/flowModelReplacement'),
  ]);
  const models = modelId ? await modelService.loadModels() : [];
  const ai = models.some(({ id }) => id === modelId) ? modelId : standInModel(models)?.id ?? modelId;
  let prepared: Awaited<ReturnType<typeof prepareSetup>>;
  try {
    prepared = await prepareSetup(conversationId, emptyChat(conversationId, name), {
      answerer: ai ? { kind: 'ai', id: ai, name: '' } : { kind: 'agent', id: flowId, name: '' },
      apps: [], level: 'never', ...given,
    });
  } catch (error) {
    if (error instanceof ChatSetupError) {
      const appName = typeof error.values?.name === 'string' ? error.values.name : undefined;
      if (error.code === 'app_missing' && appName) {
        const [{ mcpService }, { appCalled }] = await Promise.all([
          import('@/backend/services/mcp'),
          import('@/backend/services/mcp/appNames'),
        ]);
        const configs = await mcpService.loadServerConfigs();
        const app = Array.isArray(configs) ? appCalled(configs, appName) : undefined;
        throw new AutomationProblem(
          error.message,
          app?.disabled ? { kind: 'app-off', app: app.name } : { kind: 'app-missing', app: appName },
        );
      }
      if (error.code === 'app_not_reached' && appName) {
        throw new AutomationProblem(error.message, { kind: 'app-silent', app: appName });
      }
      if (error.code === 'answerer_missing' && !modelId) {
        throw new AutomationProblem(error.message, { kind: 'agent-gone' });
      }
    }
    throw error;
  }
  const { flowSnapshot, modelOverrides, chosen } = prepared;
  return { ...(flowSnapshot ? { flowDefinition: flowSnapshot } : { flowId }), ...(modelOverrides ? { modelOverrides } : {}), ...(chosen ? { chosen } : {}) };
}

/** Older automations did not say where they work: each run took the folder that was chosen last. They keep the one of their latest run. */
export async function folderOfAutomation({ id, workFolder }: PlannedExecution): Promise<string | null> {
  if (workFolder !== undefined) return workFolder;
  for (const { conversationId } of (await loadRunRecords(id)).reverse()) {
    const folder = conversationId && (await getChatProject(conversationId))?.path;
    if (folder) return folder;
  }
  return null;
}

/** The run with this chat works in the folder of its automation. */
export async function takeToFolderOf(execution: PlannedExecution, conversationId: string): Promise<void> {
  const workFolder = await folderOfAutomation(execution);
  if (!workFolder) return;
  const folder = await placeInFolder(workFolder).catch((error: unknown) => {
    if (!(error instanceof WorkspaceMutationError)) throw error;
    throw new AutomationProblem(`It cannot work in "${workFolder}": ${error.message}`, { kind: 'folder-gone', folder: workFolder });
  });
  if ((await chatFolderUse(folder.path)).missing) {
    throw new AutomationProblem(`It cannot work in "${workFolder}": the folder is missing.`, { kind: 'folder-gone', folder: workFolder });
  }
  await setFolderOfChat(conversationId, folder);
}

/** A run that keeps no chat leaves no note about its folder either. */
export async function inFolderOf<T>(
  execution: PlannedExecution,
  { conversationId, mode }: Pick<FlowRunInput, 'mode'> & { conversationId: string },
  run: () => Promise<T>,
): Promise<T> {
  await takeToFolderOf(execution, conversationId);
  try {
    return await run();
  } finally {
    if (mode === 'ephemeral') await forgetFolderOfChat(conversationId);
  }
}

/** What the agent or the AI of an automation is called. */
export async function nameOfWorker({ flowId, modelId, personaId }: PlannedExecution): Promise<string | undefined> {
  const { nameOfPersona } = await import('@/backend/services/flow/listedAgents');
  if (personaId) return nameOfPersona(personaId);
  if (modelId) {
    const { modelService } = await import('@/backend/services/model');
    const model = (await modelService.loadModels()).find(({ id }) => id === modelId);
    return model && (model.displayName || model.name);
  }
  const { flowService } = await import('@/backend/services/flow');
  const flow = await flowService.getFlow(flowId);
  return flow?.personaOwnership ? (await nameOfPersona(flow.personaOwnership.personaId)) ?? flow.name : flow?.name;
}
