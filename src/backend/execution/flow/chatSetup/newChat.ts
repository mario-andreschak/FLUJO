import { getPersona } from '@/backend/services/enduringAgents/store';
import { withoutUnreadable } from '@/backend/services/flow/agentNotReadable';
import { flowService } from '@/backend/services/flow/index';
import { modelService } from '@/backend/services/model';
import { demandOfComputer } from '@/backend/services/approvals/permissions';
import { mayStartHostProgram } from '@/backend/services/accounts/hostAccess';
import { folderToShow } from '@/backend/services/projects/chatFolder';
import { readProjectGit } from '@/backend/services/projects/projectGit';
import { loadProjectState } from '@/backend/services/projects/projectStore';
import { goneIfNotHere } from '@/backend/services/missing/goneThings';
import { isQuickChatEnabled } from '@/backend/services/workspace/modelAccess';
import type { ChatSetup, NewChat, OneAnswerer } from '@/shared/types/chatPage';
import type { Model } from '@/shared/types/model';
import { answersNewChats, newChatAiOf } from '@/shared/types/model/newChats';
import { lastChoices } from './lastChoices';

export type Answerer = ChatSetup['answerer'];

/** Nobody is there who could answer. */
export const NOBODY: OneAnswerer = { kind: 'ai', id: '', name: '' };
export const nameOfAi = (model: Model): string => model.displayName || model.name;

/** `chosen` as FLUJO knows them now. When they are gone, or nobody was chosen: the AI for new chats, or the first agent where every chat needs one. */
async function answererNow(chosen: OneAnswerer | undefined, mayUseMemory: boolean): Promise<OneAnswerer | undefined> {
  if (chosen?.kind === 'agent') {
    const agent = await flowService.getFlow(chosen.id).catch(withoutUnreadable);
    if (agent && !agent.personaOwnership) return { ...chosen, name: agent.name };
  }
  if (chosen?.kind === 'memory' && mayUseMemory) {
    const agent = await getPersona(chosen.id);
    if (agent) return { ...chosen, name: agent.name };
  }
  const agents = await flowService.loadFlows();
  if (!await isQuickChatEnabled()) {
    const first = agents.find(({ personaOwnership }) => !personaOwnership);
    return first && { kind: 'agent', id: first.id, name: first.name };
  }
  const ai = answersNewChats(await modelService.loadModels(), chosen?.id, newChatAiOf(agents));
  return ai && { kind: ai.fallbackPolicy ? 'choice' : 'ai', id: ai.id, name: nameOfAi(ai) };
}

/** Whoever was chosen, when they were deleted. */
async function goneOf(chosen: OneAnswerer | undefined, mayUseMemory: boolean) {
  if (!chosen || (chosen.kind === 'memory' && !mayUseMemory)) return undefined;
  return goneIfNotHere(chosen.kind === 'choice' ? 'ai' : chosen.kind, chosen.id);
}

/** Without a look at Git the branch of a folder that nobody has opened yet is not known. */
async function folderNow(path: string | null | undefined): Promise<ChatSetup['folder']> {
  const folder = await folderToShow(path);
  if (!folder || folder.branch || !await mayStartHostProgram()) return folder;
  await readProjectGit(folder.path).catch(() => undefined);
  return folderToShow(path);
}

/** Who answers where nobody was ever chosen. */
export const usualAnswerer = async (): Promise<OneAnswerer | undefined> => answererNow((await lastChoices()).answerer, false);

/**
 * What a new chat of this person begins with: what they chose for it, else what they chose last in a chat of their own.
 * `folder`: `null` is no folder.
 */
export async function setupOfNewChat(
  chosen: { answerer?: OneAnswerer; folder?: string | null }, { mayUseMemory }: { mayUseMemory: boolean },
): Promise<NewChat> {
  const last = await lastChoices();
  const folderBefore = async () => last.folder === undefined && last.isFromBefore ? (await loadProjectState()).activeProject : last.folder;
  const wanted = chosen.answerer ?? last.answerer;
  const [answerer = NOBODY, gone, folder, demand] = await Promise.all([
    answererNow(wanted, mayUseMemory),
    goneOf(wanted, mayUseMemory),
    chosen.folder === undefined ? folderNow(await folderBefore()).catch(() => undefined) : folderNow(chosen.folder),
    demandOfComputer(),
  ]);
  return {
    answerer,
    ...(folder ? { folder } : {}),
    level: last.level ?? (last.isFromBefore ? 'never' : 'matters'),
    ...demand,
    ...(last.meeting ? { meeting: last.meeting } : {}),
    ...(gone ? { missing: { ...gone, ...(answerer.id ? { goesOnWith: { kind: 'ai' as const, name: answerer.name } } : {}) } } : {}),
  };
}
