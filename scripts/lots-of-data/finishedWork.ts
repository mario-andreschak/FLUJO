import { createHash } from 'node:crypto';
import { ENDURING_AGENT_COLLECTIONS } from '@/backend/services/enduringAgents/collections';
import { activityIdForMailbox } from '@/backend/services/enduringAgents/ids';
import { saveIndexedCollectionItems } from '@/backend/services/enduringAgents/indexing';
import type { PersonaFlowDispatchRecord } from '@/backend/services/enduringAgents/personaDispatcher';
import { savePersonaWorkItem } from '@/backend/services/enduringAgents';
import type { PersonaActivity, PersonaMailboxItem, PersonaWorkItem } from '@/shared/types/enduringAgent';
import { saveCollectionItem } from '@/utils/storage/backend';
import { inParallel } from '@/utils/storage/folderIndex';

export interface FinishedWork {
  at: number;
  /** What was asked and what came of it. */
  asked: string;
  answer: string;
  /** A task of its own; else a chat. */
  isTask: boolean;
}

const digest = (text: string) => createHash('sha256').update(text).digest('hex');

function recordsOf(personaId: string, workspaceId: string, { at, asked, answer, isTask }: FinishedWork, index: number) {
  const kind = isTask ? 'assignment' as const : 'interactive_chat' as const;
  const mailboxItemId = `mail-${personaId}-${index}`;
  const activityId = activityIdForMailbox(mailboxItemId);
  const taskId = `work-${personaId}-${index}`;
  const conversationId = `chat-${personaId}-${index}`;
  const source = isTask ? { kind: 'assignment' as const, sourceId: taskId } : { kind: 'chat' as const, sourceId: conversationId };
  const times = { createdAt: at, updatedAt: at + 60_000, completedAt: at + 60_000 };
  const activity: PersonaActivity = {
    schemaVersion: 2, id: activityId, personaId, kind, status: 'completed', source, conversationId, startedAt: at, ...times,
    outcome: { schemaVersion: 1, resolution: 'succeeded', decisionSource: 'persona_claim', evidenceRefs: [], decidedAt: at },
  };
  const mail: PersonaMailboxItem = {
    schemaVersion: 1, id: mailboxItemId, personaId, idempotencyKey: digest(mailboxItemId), sequence: index + 1, kind, priority: 'normal',
    status: 'completed', source, summary: asked, claimedActivityId: activityId, ...times,
  };
  const dispatch: PersonaFlowDispatchRecord = {
    schemaVersion: 1, id: `dispatch-${personaId}-${index}`, workspaceId, personaId, state: 'completed', mailboxItemId, activityId,
    idempotencyDigest: digest(mailboxItemId), requestHash: digest(asked), admission: { kind, priority: 'normal', source },
    flowInput: { source: 'api', prompt: asked, conversationId } as PersonaFlowDispatchRecord['flowInput'],
    outcome: { status: 'completed', outputText: answer, conversationId, personaId, activityId, behaviorRevisionId: 'steps' } as PersonaFlowDispatchRecord['outcome'],
    terminalProjectionsSettledAt: at + 60_000, ...times,
  };
  const task: PersonaWorkItem = { schemaVersion: 1, id: taskId, personaId, title: asked.slice(0, 80), status: 'completed', priority: 'normal', dependencyIds: [], ...times };
  return { activity, mail, dispatch, task: isTask ? [task] : [] };
}

/** Saves work an agent with memory has finished, the way it lies on the disk afterwards. `before` counts what it was asked before that. */
export async function saveFinishedWork(workspaceId: string, personaId: string, works: readonly FinishedWork[], before = 0): Promise<void> {
  const records = works.map((work, index) => recordsOf(personaId, workspaceId, work, before + index));
  await saveIndexedCollectionItems(ENDURING_AGENT_COLLECTIONS.activities, personaId, records.map(({ activity }) => activity));
  await saveIndexedCollectionItems(ENDURING_AGENT_COLLECTIONS.mailboxItems, personaId, records.map(({ mail }) => mail));
  await inParallel(records, ({ dispatch }) => saveCollectionItem(ENDURING_AGENT_COLLECTIONS.flowDispatches, dispatch.id, dispatch));
  for (const { task: [task] } of records) if (task) await savePersonaWorkItem(task);
}
