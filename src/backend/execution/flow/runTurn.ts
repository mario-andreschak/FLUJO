// A run begins here: when an automation works alone, not before that is over.
import { randomUUID } from 'node:crypto';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import type { AloneAutomation } from '@/shared/types/execution/events';
import {
  holdOthersBackAsPart, isHeldBack, underHolder, waitForWorkspaceRunAdmission, type Passing,
} from './runBarrier';
import type { SharedState } from './types';

/** Lets a chat wait until no other automation works alone. It says meanwhile what it waits for. */
export async function waitForTurnOfChat(conversationId: string | undefined, who: Passing, signal?: AbortSignal): Promise<void> {
  if (!isHeldBack(who)) return;
  const tell = conversationId ? executionEventBus.emitterFor(conversationId) : undefined;
  let told: string | undefined;
  await waitForWorkspaceRunAdmission(who, signal, automation => {
    if (told !== undefined && told === automation?.id) return;
    told = automation?.id ?? '';
    tell?.({ type: 'run:held', ...(automation ? { automation } : {}) });
  }).finally(() => tell?.({ type: 'run:held', over: true }));
}

export interface RunToAdmit extends Passing {
  conversationId?: string;
  superExclusive?: boolean;
  plannedExecutionId?: string;
  plannedExecutionName?: string;
  signal?: AbortSignal;
  /** Called when the run has to wait. */
  onWait?: () => void;
}

/** The same for a chat that goes on with its answers. */
export const aloneRunOf = (chat: SharedState): Omit<RunToAdmit, 'signal' | 'onWait'> => ({
  runId: chat.logicalRunId, superExclusive: chat.superExclusive,
  plannedExecutionId: chat.plannedExecutionId, plannedExecutionName: chat.statisticsPlannedExecutionName,
});

const automationOf = ({ plannedExecutionId: id, plannedExecutionName: name }: RunToAdmit): AloneAutomation | undefined =>
  id && name ? { id, name } : undefined;

/**
 * Runs `task` once no other automation works alone. A run that works alone holds the others back for as long as `task`
 * takes. It begins with that only here: a run that first waits in the mailbox of an agent with memory would otherwise
 * stop the work ahead of it.
 */
export async function withWorkspaceRunAdmission<T>(run: RunToAdmit, task: () => Promise<T>): Promise<T> {
  const who = { runId: run.runId ?? (run.superExclusive ? randomUUID() : undefined), personaAttribution: run.personaAttribution };
  while (isHeldBack(who)) {
    run.onWait?.();
    await waitForTurnOfChat(run.conversationId, who, run.signal);
  }
  const release = run.superExclusive ? holdOthersBackAsPart(who.runId!, automationOf(run)) : undefined;
  try {
    return await underHolder(task);
  } finally {
    release?.();
  }
}
