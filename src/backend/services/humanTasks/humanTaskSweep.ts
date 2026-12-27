import { createLogger } from '@/utils/logger';
import { getCurrentWorkspace } from '@/utils/workspace';
import { isEncryptionLocked } from '@/utils/encryption/secure';
import { loadConversationMetadataReadOnly, loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { listConversationSummaries, openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { isHumanTaskOpen } from '@/backend/execution/flow/humanTask';
import { isPastDeadline } from '@/utils/shared/humanStep';
import { continueHumanTask } from './continueHumanTask';
import {
  finishedLongAgo,
  listRememberedHumanTaskEntries,
  pruneHumanTaskEntries,
  recordWaitingHumanTask,
  syncHumanTaskEntry,
  updateHumanTaskEntry,
  type HumanTaskIndexEntry,
} from './humanTaskIndex';

const log = createLogger('backend/services/humanTasks/humanTaskSweep');

const running = new Set<string>();

export interface HumanTaskSweepReport {
  continued: number;
  repaired: number;
  busy: number;
}

/** Rebuild list entries whose first index write failed after the conversation was saved. */
async function recoverMissingEntries(entries: readonly HumanTaskIndexEntry[]): Promise<void> {
  const known = new Set(entries.map(({ requestId }) => requestId));
  await listConversationSummaries();
  const chats = await openConversationIndex();
  for (const conversationId of chats.ids()) {
    if (chats.get(conversationId)?.status !== 'awaiting_tool_approval') continue;
    let state;
    try {
      state = await loadConversationMetadataReadOnly(conversationId, { throwOnReadError: true });
    } catch (error) {
      log.warn('Could not check a chat for a missing Human step list entry', { conversationId, error });
      continue;
    }
    if (!state?.humanTask || known.has(state.humanTask.requestId)) continue;
    await recordWaitingHumanTask(state, conversationId, state.pendingToolCalls?.map(({ id }) => id) ?? []);
    known.add(state.humanTask.requestId);
  }
}

/** Put a list entry right when its conversation no longer waits for that step. */
async function repairEntry(entry: HumanTaskIndexEntry, now: Date): Promise<boolean> {
  const state = await loadConversationState(entry.conversationId, { throwOnReadError: true });
  if (isHumanTaskOpen(state, entry.requestId)) return false;
  const applied = state?.humanTaskLog?.find((record) => record.requestId === entry.requestId);
  await syncHumanTaskEntry(() => updateHumanTaskEntry(entry.requestId, applied
    ? { status: 'applied', outcome: applied.outcome, decisionId: applied.decisionId, decidedAt: applied.decidedAt, finishedAt: now.toISOString() }
    : { status: 'cancelled', finishedAt: now.toISOString() }, now), 'repair');
  return true;
}

/**
 * Look after Human steps without anyone asking (#1095). Runs every minute and once at
 * start-up, for one workspace at a time:
 * - a step past its deadline gets a time-out and its run goes on, by the step's choice;
 * - a saved answer whose run has not gone on yet (FLUJO was busy, or stopped in
 *   between) is picked up again;
 * - list entries that no longer match a waiting step are put right, and old ones go.
 * Each step starts independently under the existing conversation and run admission
 * controls. One long run therefore cannot hold later answers or deadlines back.
 *
 * The minute sweep only opens steps that are due, and reads nothing when there are none. The start-up sweep (`full`) opens
 * every waiting step once, because FLUJO may have stopped right after an answer was
 * saved and before the list said so.
 */
export async function sweepHumanTasks(
  now: Date = new Date(),
  options: { full?: boolean } = {},
): Promise<HumanTaskSweepReport> {
  const report: HumanTaskSweepReport = { continued: 0, repaired: 0, busy: 0 };
  const workspace = getCurrentWorkspace();
  let entries = await listRememberedHumanTaskEntries();
  if (options.full === true) {
    await recoverMissingEntries(entries);
    entries = await listRememberedHumanTaskEntries();
  }
  const due = entries.filter((entry) => entry.status === 'decided'
    || (entry.status === 'waiting' && (options.full === true || isPastDeadline(entry, now))));
  const outdated = entries.some((entry) => finishedLongAgo(entry, now.getTime()));
  if ((due.length === 0 && !outdated) || await isEncryptionLocked()) return report;
  const continuations = due.flatMap((entry) => {
    const work = `${workspace}\0${entry.requestId}`;
    if (running.has(work)) return [];
    running.add(work);
    return [(async () => {
      try {
        const result = await continueHumanTask(entry.conversationId, { requestId: entry.requestId, expire: true, now });
        if (result.status === 'continued' || result.status === 'dispatched') report.continued += 1;
        else if (result.status === 'busy') report.busy += 1;
        else if (result.status === 'idle' && await repairEntry(entry, now)) report.repaired += 1;
        else if (result.status === 'blocked') log.warn('A Human step cannot go on', { requestId: entry.requestId, reason: result.reason });
      } catch (error) {
        log.warn('Could not continue a Human step; the next sweep tries again', { requestId: entry.requestId, error });
      } finally {
        running.delete(work);
      }
    })()];
  });
  await Promise.all(continuations);
  if (outdated) await pruneHumanTaskEntries(now);
  return report;
}
