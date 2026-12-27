import { openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { flowService } from '@/backend/services/flow';
import { recordChange, type SharedEditor } from '@/backend/services/sharedItems/guard';
import type { Flow } from '@/shared/types/flow';
import { isWritten, type FlowPlace } from '@/shared/utils/flowPlaces';
import { mergeFlows } from '@/shared/utils/mergeFlows';
import { getCurrentWorkspace } from '@/utils/workspace';
import { refusalOf, type Refusal } from '@/shared/refusal';

export interface FlowEdit {
  /** The agent as the page last read it. */
  base: Flow;
  /** The same agent with what the person changed. */
  mine: Flow;
  /** Something was taken out or replaced, so what is there now is wanted as a version. */
  keepsVersion?: boolean;
}

type FlowEditOutcome =
  | { status: 'saved'; flow: Flow }
  | { status: 'not-found' }
  | { status: 'refused' } & Refusal;

/** When the last edit of an agent was saved, and by whom. After a restart every state counts as finished. */
const lastEdits = new Map<string, { at?: number; by?: string }>();

async function wasUsedSince(flowId: string, time: number): Promise<boolean> {
  const chats = await openConversationIndex();
  for (const id of chats.ids()) {
    const chat = chats.get(id);
    if (chat?.flowId === flowId && Math.max(chat.createdAt, chat.lastUserMessageAt ?? 0) >= time) return true;
  }
  return false;
}

/**
 * Saves what a person changed on the page of an agent. It is joined with what others saved meanwhile. What it
 * replaces becomes a version when the edit asks for it, when somebody tried or used it, when another person left it
 * like that, or when it holds a text the edit took the place of; the states between two pauses while typing do not.
 */
export async function saveFlowEdit(flowId: string, edit: FlowEdit, editor: SharedEditor | null): Promise<FlowEditOutcome> {
  const key = JSON.stringify([getCurrentWorkspace(), flowId]);
  const by = editor?.user.id;
  let goesOn = false;
  let replaced: FlowPlace[] = [];
  const result = await flowService.updateStoredFlow(flowId, stored => {
    const merged = mergeFlows({ ...edit.base, id: flowId }, { ...edit.mine, id: flowId }, stored);
    const last = lastEdits.get(key);
    replaced = merged.replaced.filter(isWritten);
    const areBothTyping = edit.base.updatedAt !== stored.updatedAt;
    goesOn = !edit.keepsVersion && merged.replaced.length === 0 && last !== undefined && last.at === stored.updatedAt && (last.by === by || areBothTyping);
    const { id, apiName, favorite, folder, createdAt, updatedAt, personaOwnership, executionDependencies } = stored;
    return { ...merged.flow, id, apiName, favorite, folder, createdAt, updatedAt, personaOwnership, executionDependencies };
  }, {
    keepsVersion: async previous => {
      if (replaced.length > 0) return { places: replaced, ...(editor ? { by: editor.user.displayName } : {}) };
      goesOn = goesOn && !await wasUsedSince(flowId, previous.updatedAt ?? 0);
      return !goesOn;
    },
  });
  if (!result.found) return { status: 'not-found' };
  if (!result.success || !result.flow) return { status: 'refused', ...refusalOf(result, 'Failed to update flow') };
  lastEdits.set(key, { at: result.flow.updatedAt, by });
  await recordChange(editor, {
    kind: 'flow', itemId: flowId, action: 'saved', before: result.before, after: result.flow, goesOn,
  });
  return { status: 'saved', flow: result.flow };
}
