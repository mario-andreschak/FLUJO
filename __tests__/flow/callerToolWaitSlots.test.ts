/**
 * #1975: a run that waits for its app gives its run slot back when another
 * run needs one. Only a run of the workspace that needs the slot goes, unless
 * every slot of FLUJO is taken: one person's request never stops another
 * person's waiting run for a slot it would not get.
 */
import type OpenAI from 'openai';
import type { RunSlotsFull } from '@/backend/execution/flow/runAdmission';

jest.mock('@/backend/execution/flow/runAdmission', () => {
  const freers: Array<(full: RunSlotsFull) => boolean> = [];
  return { freers, onRunSlotsFull: (free: (full: RunSlotsFull) => boolean) => { freers.push(free); } };
});

import { CALLER_TOOL_SET, isWaitingForCaller, offerCallerTools } from '@/backend/execution/flow/callerToolWait';
import { executeToolSetTool, toolSetToolsFor, type ToolSetOutcome } from '@/backend/execution/flow/toolSets';
import { runWithWorkspace } from '@/utils/workspace';
import { waitUntil } from '../helpers/waitFor';

const appTool: OpenAI.ChatCompletionFunctionTool = { type: 'function', function: { name: 'read_marker', parameters: { type: 'object', properties: {} } } };

/** A run in `workspace` whose step called the app's tool and now waits for the app. */
function waitingRun(workspace: string, conversationId: string): { stopped: jest.Mock; outcome: Promise<ToolSetOutcome> } {
  return runWithWorkspace(workspace, () => {
    const stopped = jest.fn();
    offerCallerTools(conversationId, [appTool], stopped);
    toolSetToolsFor([CALLER_TOOL_SET], { conversationId }, new Set());
    return { stopped, outcome: executeToolSetTool('read_marker', {}, { conversationId }) };
  });
}

const waits = (workspace: string, conversationId: string) => runWithWorkspace(workspace, () => isWaitingForCaller(conversationId));

it('frees a slot from the workspace that needs it, and from another one only when every slot is taken', async () => {
  const freers: Array<(full: RunSlotsFull) => boolean> = jest.requireMock('@/backend/execution/flow/runAdmission').freers;
  const free = (full: RunSlotsFull) => freers.some(freer => freer(full));
  const first = waitingRun('team-a', 'conversation-a');
  const second = waitingRun('team-b', 'conversation-b');
  await waitUntil(() => waits('team-a', 'conversation-a') && waits('team-b', 'conversation-b'), { waitingFor: 'both runs to wait' });

  expect(runWithWorkspace('team-c', () => free({ workspace: 'team-c', processFull: false, reason: 'slots' }))).toBe(false);
  expect(waits('team-a', 'conversation-a') && waits('team-b', 'conversation-b')).toBe(true);

  expect(runWithWorkspace('team-b', () => free({ workspace: 'team-b', processFull: false, reason: 'slots' }))).toBe(true);
  expect(await second.outcome).toMatchObject({ success: false });
  expect(second.stopped).toHaveBeenCalledTimes(1);
  expect(waits('team-a', 'conversation-a')).toBe(true);

  expect(runWithWorkspace('team-c', () => free({ workspace: 'team-c', processFull: true, reason: 'slots' }))).toBe(true);
  expect(await first.outcome).toMatchObject({ success: false });
  expect(first.stopped).toHaveBeenCalledTimes(1);
});
