import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import isEqual from 'lodash/isEqual';
import path from 'path';
import { BesideTeam, type BesideMember, type BoardAction, type BoardTool, type TeamBatch, type TeamEvent, type WaitResult } from 'flujo-factory/team';
import { classifyAttachment, looksLikeText } from '@/shared/chatAttachments/formats';
import { writeRunResource } from '@/backend/services/runResources';
import type { FleetErrorCode } from '@/shared/types/fleet';
import { retryTransientFileOperation, saysDiskFull } from '@/utils/transientFileRetry';
import { createLogger } from '@/utils/logger';
import { oneAfterTheOther } from '@/utils/oneAfterTheOther';
import { bindToCurrentWorkspace, getCurrentWorkspace, workspaceCacheKey } from '@/utils/workspace';
import { startHelper, type HelperResult } from '@/backend/execution/flow/helperAgents/startHelper';
import { isConversationExecutionLocked } from '@/backend/execution/flow/conversationExecutionLock';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { deletedConversations } from '@/backend/execution/flow/conversationTrash';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { hasAllAnswers, isWaitingForPerson } from '@/backend/execution/flow/pendingInputs';
import { stopConversationRun } from '@/backend/execution/flow/stopConversationRun';
import { registerToolSet } from '@/backend/execution/flow/toolSets';
import type { ToolDefinition } from '@/backend/execution/flow/types';
import { goalAcceptance } from '@/shared/types/ultrateam';
import { ultrateamToolSetName } from './chatTeams';
import { factoryAgentsFor, type UltrateamProposal } from './teamSpec';
import { tellChange } from '@/utils/workspaceChanges';
import { deliverTeamMessageToChat, flushTeamOutbox } from './chatDelivery';
import { SHOWN_CHARACTERS, boardFiles, readBoardFile } from './handIn';
import { readHandIn, readsHandIn } from './findHandIn';
import { folderOfChat } from '@/backend/services/projects/chatFolder';
import { runRemoteTurn, type RemoteTurnResult } from './remoteMembers';
import { getMeeting, isMeetingGone } from '@/backend/services/meetings/store';
import { chatAbove } from '@/backend/execution/meeting/participantTargets';
import { withMeetingControlLock } from '@/backend/services/meetings/controlLock';
import { pauseTeamOfStoppedMeeting, unpauseTeamOfContinuedMeeting, wasMissedByStop, type MeetingBefore } from './meetingSink';
import { TEST_COMMANDS, TeamGates, unusableHandIn, unusableTests, type GatedTask } from './teamGates';
import { continueWorkOf, currentStarter } from '@/backend/services/accounts/context';
import { isForSomebodyElse, whoseSavedWork, whoseWorkNow } from '@/backend/services/accounts/whoseWork';
import { limitedMachine, linkedMachineMark, runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { outsideMembersRefusal } from './teamSettings';
import { fleetSummaryOf, isDoneOnBoard, readUltrateamSummaryView } from './teamFleetSummary';
import {
  ULTRATEAM_GOAL_TASK, createUltrateamRecord, deleteUltrateamRecord, tellChatOfTeam, hasUltrateamEnded, keepUltrateamGoal, listUltrateams, loadUltrateam, mutateUltrateam, ultrateamBoardPath, ultrateamDirectory,
  type TeamChatMessage, type UltrateamFleetSummary, type UltrateamMemberRecord, type UltrateamRecord, type UltrateamReplaceReason, type UltrateamSink,
} from './teamStore';

/**
 * Runs Ultrateams (#1706 step 5) on FACTORY's in-process board. Each FLUJO
 * member is a seat on the board (its agent id, which owns its tasks) with an
 * agent sitting in it: a helper (`startHelper`) whose child conversation stays
 * the same for every turn. Between turns a member waits without using any AI
 * and is woken by FACTORY's change feed when it has new work or mail. The team
 * ends when the reviewer accepted the lead's whole job; the lead's answer then
 * goes back into the chat. Outside members (Claude Code or Codex) are FACTORY's
 * own local workers on the same board.
 *
 * A seat can get a fresh agent (#1880): the person or the chat replaces the
 * member, its AI or machine changes, or its turns fail again and again. The
 * board keeps everything the seat owns, so the fresh agent goes on with it.
 * A member on another machine (#1889) runs its turns there (remoteMembers.ts).
 *
 * A task can change while a member works on it (#1918). When somebody else's change ends the member's work (a new text,
 * another owner, taken back), its running turn ends too, and it goes on with what the board says now: a helper in the
 * same conversation, an outside member with a new start of its program.
 */

const log = createLogger('backend/services/ultrateam/teamRunner');

/** How long work a member left undone waits before it is offered again (then twice as long each time). */
const NUDGE_MS = 120_000;
/** A failed turn is tried again after this pause, doubling up to RETRY_MAX_MS; a later success resets it. */
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 10 * 60_000;
/** After this many failed turns in a row the seat gets one fresh agent; if that one fails as often, the member rests. */
export const FAILED_TURNS_IN_A_ROW = 3;
/** A member that stopped after failing again and again tries again by itself after this rest, twice as long each time. */
export const FAILED_REST_MS = 15 * 60_000;
export const FAILED_REST_MAX_MS = 2 * 60 * 60_000;
/** A member whose machine stays out of reach this long is told about in the chat, once per outage; it keeps waiting. */
export const UNREACHABLE_NOTE_MS = 30 * 60_000;
/** How long replacing or retiring a member waits for its running turn to end after it was told to stop. */
const LOOP_END_WAIT_MS = 30_000;
/** Events kept per team for its card; older ones are still on the board (teamEvents.ts pages through all of them). */
const RECENT_EVENTS = 300;
const CLOSED_TASKS = new Set(['accepted', 'delivered', 'cancelled']);

interface RunningTurn {
  /** Ends only this turn; the member goes on with the next one. */
  end: AbortController;
  machineId?: string;
}

interface LiveTeam {
  teamId: string;
  conversationId: string;
  team: BesideTeam;
  loops: Map<string, AbortController>;
  /** Each member loop's end, so a finished team lets running turns end before it lets go of the board. */
  ended: Map<string, Promise<void>>;
  /** Members whose turn is running right now: how to end each turn, and the machine it runs on. */
  busy: Map<string, RunningTurn>;
  /** Members that go on by themselves although none of their turns runs here: before the next try, with work left undone, or as a program of its own. */
  goesOn: Set<string>;
  /** As of the last look at the saved team. */
  isPaused: boolean;
  /** Open tasks of members who left that the lead was already told about. */
  toldAboutRetired: Set<string>;
  /** Each member's board tools, registered when its loop first starts (also for members added later). */
  toolSets: Map<string, () => void>;
  release: Array<() => void>;
  recent: TeamEvent[];
  resume: { promise: Promise<void>; open: () => void };
  /** Runs the tests the lead declared for a task, once the reviewer accepted it. */
  gates: TeamGates;
  finishing?: Promise<void>;
  accepted?: boolean;
  counting?: Promise<void>;
  hasToCount?: boolean;
  /** The linked machine that started the team; every member's turn is its work (none: this machine's own). */
  startedByMachine?: string;
  /** The person every member's turn is for. */
  startedBy?: string;
}

const host = globalThis as typeof globalThis & { __flujoUltrateams?: Map<string, LiveTeam>; __flujoUltrateamStops?: Map<string, Promise<unknown>> };
const liveTeams = (): Map<string, LiveTeam> => (host.__flujoUltrateams ??= new Map());
const liveKey = (teamId: string) => workspaceCacheKey('ultrateam', teamId);
const liveTeam = (teamId: string): LiveTeam | undefined => liveTeams().get(liveKey(teamId));

/** Turns of the agent in the seat now; records from before seats counted every turn in `turns`. */
export function occupantTurnsOf(member: Pick<UltrateamMemberRecord, 'occupantTurns' | 'turns'>): number {
  return member.occupantTurns ?? member.turns ?? 0;
}

function occupantUsageOf(member: Pick<UltrateamMemberRecord, 'occupantUsage' | 'formerOccupants' | 'usage'>): { inputTokens: number; outputTokens: number } {
  return member.occupantUsage ?? (member.formerOccupants?.length ? undefined : member.usage) ?? { inputTokens: 0, outputTokens: 0 };
}

function wakeReason(actions: BoardAction[]): string {
  return actions.map((item) => 'unread' in item
    ? `${item.unread} unread message${item.unread === 1 ? '' : 's'} (read them with factory_inbox)`
    : `${item.action} ${item.taskId}`).join(', ') || 'a look at the board';
}

function openGate(): LiveTeam['resume'] {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => { open = resolve; });
  return { promise, open };
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); }
    signal.addEventListener('abort', done, { once: true });
  });
}

/**
 * One board tool call of a member, here or through the relay of a member on another machine. Members who left the
 * team get no new work (#1894): giving one a task is refused in plain words, and `factory_status` shows its
 * seat as retired, so the lead does not mistake it for a builder that can take work. A task whose tests could never
 * run is refused with what to write instead (#1965). A hand-in is found by its task as well as by its id.
 */
export async function callMemberBoardTool(teamId: string, handle: Pick<BesideMember, 'call'>, toolName: string, args: Record<string, unknown>): Promise<unknown> {
  const unusable = await unusableTests(toolName, args) ?? await unusableHandIn(handle, toolName, args);
  if (unusable) throw new Error(unusable);
  if (readsHandIn(toolName, args)) return readHandIn(handle, toolName, args);
  const givesWork = toolName === 'factory_assign' || toolName === 'factory_change_task';
  if (!givesWork && toolName !== 'factory_status') return handle.call(toolName, args);
  const retired = new Set((await loadUltrateam(teamId))?.members.filter((member) => member.retired).map((member) => member.name) ?? []);
  if (givesWork && typeof args.assignee === 'string' && retired.has(args.assignee)) {
    throw new Error(`${args.assignee} left the team and takes no new work. Give the task to a builder who is on the team: factory_status shows who.`);
  }
  const answer = await handle.call(toolName, args);
  if (toolName !== 'factory_status' || retired.size === 0 || !answer || typeof answer !== 'object') return answer;
  const status = answer as { cells?: unknown };
  if (!Array.isArray(status.cells)) return answer;
  return {
    ...status,
    cells: status.cells.map((cell: { id?: unknown }) => typeof cell?.id === 'string' && retired.has(cell.id) ? { ...cell, status: 'retired', note: 'Left the team; takes no new work.' } : cell),
  };
}

/** The board tools of one member, offered as FLUJO tools under the member's own name. */
function memberToolSet(teamId: string, handle: BesideMember, boardTools: BoardTool[]) {
  const tools = boardTools.map((tool): ToolDefinition => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema as ToolDefinition['inputSchema'] }));
  return {
    tools: () => tools,
    execute: async (toolName: string, args: Record<string, unknown>) => {
      try {
        return { success: true, data: await callMemberBoardTool(teamId, handle, toolName, args ?? {}) };
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}

async function ensureMemberToolSet(live: LiveTeam, name: string): Promise<void> {
  if (live.toolSets.has(name)) return;
  const handle = live.team.member(name);
  const { tools } = await handle.about();
  if (live.toolSets.has(name) || liveTeam(live.teamId) !== live) return;
  live.toolSets.set(name, registerToolSet(ultrateamToolSetName(live.teamId, name), memberToolSet(live.teamId, handle, tools)));
}

function releaseMemberToolSet(live: LiveTeam, name: string): void {
  const release = live.toolSets.get(name);
  live.toolSets.delete(name);
  release?.();
}

const TAKEOVER_REASON: Record<UltrateamReplaceReason, string> = {
  replaced: 'the person gave this seat a fresh agent',
  failed: 'the agent before you kept failing',
  'model-changed': 'the seat got another AI',
  'machine-changed': 'the seat moved to another machine',
};

async function firstPrompt(record: UltrateamRecord, member: UltrateamMemberRecord, handle: BesideMember, actions: BoardAction[]): Promise<string> {
  const role = member.role === 'lead'
    ? `You lead this team. Claim the team's job, split it into one task per builder with factory_assign (parentTask set to the job), then end your turn. Once every piece is accepted you are woken with "integrate": put the pieces together and hand in the whole job with factory_submit_workspace. Your hand-in is what the person gets, so its summary and files are the final answer. Answer your team's questions with factory_message. When a command can check a piece, declare it as a gate with scope "development" and a timeoutMs: FLUJO runs the tests you declare by itself after the review, on a fresh copy of the handed-in files only, and a failed test sends the piece back to its builder. So say in the task which files to hand in, its tests too. ${TEST_COMMANDS} Builders can join or leave while the team works: factory_status shows who is on the team now.`
    : undefined;
  const former = member.formerOccupants?.at(-1);
  return [
    await handle.prompt({ ...(member.instructions ? { instructions: member.instructions } : {}), ...(role ? { rolePrompt: role } : {}) }),
    'You work in FLUJO and may have no folder of your own: hand in work with factory_submit_workspace and files (each with its path and content).',
    `The team's goal: ${record.goal}`,
    ...(former ? [`You take over the seat ${member.name} from an earlier agent (${TAKEOVER_REASON[former.reason]}). Everything the seat owns is still yours: its tasks, hand-ins, reviews and messages are on the board. Read them (factory_workflow {action:"next"}, factory_inbox with unreadOnly false) and go on from where the work stands.`] : []),
    `The board has something for you now: ${wakeReason(actions)}.`,
  ].join('\n\n');
}

function nextPrompt(member: UltrateamMemberRecord, actions: BoardAction[]): string {
  const instructions = member.instructions ?? '';
  return [
    `You were woken up because the board has something for you now: ${wakeReason(actions)}. Start with factory_workflow {action:"next"}.`,
    ...((member.instructionsSeen ?? instructions) !== instructions ? [instructions ? `Your instructions changed. From now on: ${instructions}` : 'Your earlier extra instructions no longer apply.'] : []),
  ].join('\n\n');
}

/** A new AI or machine for the seat gets a fresh agent there; the board keeps the seat's work. */
function seatChange(member: UltrateamMemberRecord): UltrateamReplaceReason | undefined {
  if (occupantTurnsOf(member) === 0) return undefined;
  if (member.conversationMachineId !== undefined && (member.machineId ?? '') !== member.conversationMachineId) return 'machine-changed';
  if (member.conversationModel !== undefined && (member.model ?? '') !== member.conversationModel) return 'model-changed';
  return undefined;
}

/** Gives a member's seat a fresh agent (a new child conversation); the old one is kept in `formerOccupants`. */
export async function giveSeatFreshAgent(teamId: string, name: string, reason: UltrateamReplaceReason, changes: Partial<UltrateamMemberRecord> = {}): Promise<UltrateamRecord | null> {
  return mutateUltrateam(teamId, (current) => ({
    ...current,
    members: current.members.map((member) => member.name !== name ? member : {
      ...member,
      ...changes,
      formerOccupants: [...(member.formerOccupants ?? []), {
        childConversationId: member.childConversationId,
        ...(member.conversationModel ?? member.model ? { model: member.conversationModel ?? member.model } : {}),
        ...(member.conversationMachineId ?? member.machineId ? { machineId: member.conversationMachineId ?? member.machineId } : {}),
        turns: occupantTurnsOf(member), endedAt: Date.now(), reason,
      }],
      childConversationId: randomUUID(),
      occupantTurns: 0,
      occupantUsage: { inputTokens: 0, outputTokens: 0 },
      conversationModel: undefined,
      conversationMachineId: undefined,
      instructionsSeen: undefined,
      conversationBegun: undefined,
      failures: 0,
      failed: undefined,
      stopped: false,
      ...(reason === 'failed' ? {} : { lastError: undefined, lastProblem: undefined }),
    }),
  }));
}

async function runTurn(live: LiveTeam, record: UltrateamRecord, member: UltrateamMemberRecord, handle: BesideMember, wait: WaitResult, first: boolean, continueConversation: boolean, signal: AbortSignal): Promise<RemoteTurnResult | HelperResult> {
  const prompt = first ? await firstPrompt(record, member, handle, wait.actions) : nextPrompt(member, wait.actions);
  if (member.machineId) {
    return runRemoteTurn(member.machineId, {
      teamId: live.teamId, member: member.name, homeWorkspace: getCurrentWorkspace(), goal: record.goal, label: member.name, prompt,
      childConversationId: member.childConversationId, continueConversation,
      ...(member.model ? { model: member.model } : {}), ...(member.effort ? { effort: member.effort } : {}),
    }, signal);
  }
  return startHelper({
    parentConversationId: record.conversationId,
    prompt,
    label: member.name,
    ...(member.model ? { model: member.model } : {}),
    ...(member.apps ? { apps: member.apps } : {}),
    modelOverrides: member.effort ? { reasoningEffort: member.effort } : null,
    toolSets: [ultrateamToolSetName(live.teamId, member.name)],
    deliverToParent: false,
    childConversationId: member.childConversationId,
    ...(continueConversation ? { continueConversation: true } : {}),
    signal,
  });
}

/** What went wrong last, and its code where the person gets words of their own for it. */
function lastError(error: string, problem: FleetErrorCode | undefined = saysDiskFull(error) ? 'DISK_FULL' : undefined): Pick<UltrateamMemberRecord, 'lastError' | 'lastProblem'> {
  return { lastError: error, lastProblem: problem };
}

/** How long a member rests the `rests`-th time in a row. */
export function restAfter(rests: number): number {
  return Math.min(FAILED_REST_MAX_MS, FAILED_REST_MS * 2 ** Math.max(0, rests - 1));
}

/**
 * After failing again and again (and once more with a fresh agent) a member rests; the rest of the team goes on. The
 * sweep lets it try again after its rest (healFailedMembers), so a passing outage never stops it for good, and a lasting
 * one costs fewer and fewer turns.
 */
async function markFailed(live: LiveTeam, name: string, error: string): Promise<void> {
  const at = Date.now();
  const record = await mutateUltrateam(live.teamId, (current) => ({
    ...current,
    members: current.members.map((member) => member.name === name
      ? { ...member, rests: (member.rests ?? 0) + 1, failed: { at, error, restMs: restAfter((member.rests ?? 0) + 1) }, ...lastError(error) }
      : member),
  }));
  const member = record?.members.find((candidate) => candidate.name === name);
  if (!record || !member) return;
  live.goesOn.add(name);
  log.warn('An Ultrateam member rests after failing again and again; the rest of the team goes on', { teamId: live.teamId, member: name, rests: member.rests, error });
  if ((member.rests ?? 1) > 1) return;
  const told = `${name} paused its work: its turns failed ${FAILED_TURNS_IN_A_ROW} times in a row, also after it got a fresh start. The last error: ${error}\n\nThe rest of the team goes on, and ${name} tries again by itself in ${restAfter(1) / 60_000} minutes`;
  await deliverTeamMessageToChat(record, {
    id: `ultrateam-failed-${record.teamId}-${name}-${at}`,
    kind: 'message',
    senderConversationId: member.childConversationId,
    senderName: member.name,
    shown: `${told}.`,
    content: `${told} (if it keeps failing, it waits longer each time and you are not told again). To go on at once, team_member {teamId:"${record.teamId}", action:"replace", name:"${name}"} gives the seat a fresh agent (you can name another model, effort or machine). Tell the person if you cannot fix it.`,
  });
}

/** The chat hears once that a member's machine has been out of reach for a long time; the member keeps waiting for it. */
async function tellMachineOutOfReach(live: LiveTeam, seat: UltrateamMemberRecord, since: number, error: string): Promise<void> {
  const record = await loadUltrateam(live.teamId);
  if (!record) return;
  const minutes = Math.round((Date.now() - since) / 60_000);
  const told = `${seat.name} has not reached its machine for ${minutes} minutes: ${error}\n\nFLUJO keeps trying by itself, and ${seat.name}'s work waits for it.`;
  await deliverTeamMessageToChat(record, {
    id: `ultrateam-unreachable-${record.teamId}-${seat.name}-${since}`,
    kind: 'message',
    senderConversationId: seat.childConversationId,
    senderName: seat.name,
    shown: told,
    content: `${told} To go on without that machine, team_member {teamId:"${record.teamId}", action:"replace", name:"${seat.name}", machineId:""} gives the seat a fresh agent on the team's machine (or name another machine). Tell the person if that machine should be switched on.`,
  });
}

async function memberWaitsOrRuns(conversationId: string): Promise<boolean> {
  if (isConversationExecutionLocked(conversationId)) return true;
  const saved = await loadConversationState(conversationId).catch(() => undefined);
  return saved?.status === 'awaiting_tool_approval'
    && (isWaitingForPerson(saved) || hasAllAnswers(saved) || Boolean(saved.pendingToolCalls?.length));
}

async function legacyOccupantUsage(
  member: UltrateamMemberRecord,
  convInput: number,
  convOutput: number,
  interrupted: boolean,
): Promise<{ inputTokens: number; outputTokens: number }> {
  if (member.occupantUsage || !member.formerOccupants?.length) return occupantUsageOf(member);
  if (occupantTurnsOf(member) === 0) return { inputTokens: 0, outputTokens: 0 };
  if (member.formerOccupants.some((former) => Boolean(former.machineId))) {
    return interrupted ? { inputTokens: 0, outputTokens: 0 } : { inputTokens: convInput, outputTokens: convOutput };
  }
  let formerIn = 0;
  let formerOut = 0;
  for (const former of member.formerOccupants) {
    const saved = getConversationStates().get(former.childConversationId)
      ?? await loadConversationState(former.childConversationId).catch(() => undefined);
    formerIn += saved?.usage?.promptTokens ?? 0;
    formerOut += saved?.usage?.completionTokens ?? 0;
  }
  return {
    inputTokens: Math.max(0, (member.usage?.inputTokens ?? 0) - formerIn),
    outputTokens: Math.max(0, (member.usage?.outputTokens ?? 0) - formerOut),
  };
}

async function reconcileSavedLocalUsage(teamId: string): Promise<void> {
  const record = await loadUltrateam(teamId);
  if (!record) return;
  const settled = new Map<string, {
    inputTokens: number;
    outputTokens: number;
    baseline: { inputTokens: number; outputTokens: number };
    needsOccupantUsage: boolean;
    hadTeamTurn: boolean;
    completed: boolean;
  }>();
  for (const member of record.members) {
    if (member.outside || member.machineId || isConversationExecutionLocked(member.childConversationId)) continue;
    const saved = getConversationStates().get(member.childConversationId)
      ?? await loadConversationState(member.childConversationId).catch(() => undefined);
    if (!saved || saved.status === 'awaiting_tool_approval' || saved.status === 'running') continue;
    const inputTokens = saved.usage?.promptTokens ?? 0;
    const outputTokens = saved.usage?.completionTokens ?? 0;
    const interrupted = saved.recovery?.classification === 'interrupted';
    const baseline = await legacyOccupantUsage(member, inputTokens, outputTokens, interrupted);
    const needsOccupantUsage = !member.occupantUsage && Boolean(member.formerOccupants?.length);
    if (!needsOccupantUsage && inputTokens <= baseline.inputTokens && outputTokens <= baseline.outputTokens) continue;
    const hadTeamTurn = occupantTurnsOf(member) > 0
      || saved.messages.some((message) => typeof message.content === 'string' && message.content.includes("The team's goal:"));
    settled.set(member.childConversationId, {
      inputTokens,
      outputTokens,
      baseline,
      needsOccupantUsage,
      hadTeamTurn,
      completed: saved.status === 'completed' || saved.status === 'capped',
    });
  }
  if (settled.size === 0) return;
  await mutateUltrateam(teamId, (current) => {
    let changed = false;
    const members = current.members.map((candidate) => {
      const found = settled.get(candidate.childConversationId);
      if (!found) return candidate;
      const already = candidate.occupantUsage ?? found.baseline;
      const deltaIn = Math.max(0, found.inputTokens - already.inputTokens);
      const deltaOut = Math.max(0, found.outputTokens - already.outputTokens);
      if (deltaIn === 0 && deltaOut === 0 && (!found.needsOccupantUsage || candidate.occupantUsage)) return candidate;
      changed = true;
      const uncountedFirst = occupantTurnsOf(candidate) === 0 && found.hadTeamTurn;
      return {
        ...candidate,
        ...(uncountedFirst ? {
          turns: (candidate.turns ?? 0) + 1,
          occupantTurns: found.completed ? 1 : Math.max(1, occupantTurnsOf(candidate)),
          conversationBegun: true,
          conversationModel: candidate.model ?? '',
          conversationMachineId: candidate.machineId ?? '',
          instructionsSeen: candidate.instructions ?? '',
        } : {}),
        ...(deltaIn > 0 || deltaOut > 0 ? {
          usage: {
            inputTokens: (candidate.usage?.inputTokens ?? 0) + deltaIn,
            outputTokens: (candidate.usage?.outputTokens ?? 0) + deltaOut,
          },
        } : {}),
        occupantUsage: {
          inputTokens: already.inputTokens + deltaIn,
          outputTokens: already.outputTokens + deltaOut,
        },
      };
    });
    return changed ? { ...current, members } : undefined;
  });
}

async function untilMemberTurnIsFree(
  conversationId: string,
  signal: AbortSignal,
  thenGoesOn: <T>(wait: Promise<T>) => Promise<T>,
): Promise<boolean> {
  if (!await memberWaitsOrRuns(conversationId)) return false;
  return thenGoesOn((async () => {
    let waited = false;
    let wake = () => {};
    const stopHearing = executionEventBus.subscribe(conversationId, () => wake());
    try {
      while (!signal.aborted && await memberWaitsOrRuns(conversationId)) {
        waited = true;
        await Promise.race([new Promise<void>((resolve) => { wake = resolve; }), sleep(1_000, signal)]);
      }
      return waited;
    } finally {
      stopHearing();
    }
  })());
}

async function runMember(live: LiveTeam, name: string, signal: AbortSignal, initialWaiting?: UltrateamMemberRecord): Promise<void> {
  await ensureMemberToolSet(live, name);
  const handle = live.team.member(name);
  // Work that is still waiting after a pause, a failed turn or a stopped chat is taken up again at once.
  let again: WaitResult | undefined;
  const stillWaiting = async (): Promise<WaitResult | undefined> => {
    const now = await handle.pending();
    return now.actions.length && !now.done ? { ...now, reason: 'work' } : undefined;
  };
  const thenGoesOn = async <T>(wait: Promise<T>): Promise<T> => {
    live.goesOn.add(name);
    try { return await wait; } finally { live.goesOn.delete(name); }
  };
  const waitForWork = () => handle.waitForWork({ signal, nudgeMs: NUDGE_MS });
  const holdWhilePaused = async () => {
    await Promise.race([live.resume.promise, sleep(60_000, signal)]);
    again = await stillWaiting();
  };
  // Turns that could not reach the member's machine: waited out, never counted against the agent.
  let unreachableInARow = 0;
  let unreachableSince: number | undefined;
  let toldUnreachable = false;
  const finishWaitingLocalTurn = async (seat: UltrateamMemberRecord, first: boolean): Promise<boolean> => {
    if (seat.machineId || !await untilMemberTurnIsFree(seat.childConversationId, signal, thenGoesOn)) return false;
    if (signal.aborted) return true;
    const saved = getConversationStates().get(seat.childConversationId)
      ?? await loadConversationState(seat.childConversationId).catch(() => undefined);
    const hadTeamTurn = !first || Boolean(saved?.messages.some((message) => typeof message.content === 'string' && message.content.includes("The team's goal:")));
    const convInput = saved?.usage?.promptTokens ?? 0;
    const convOutput = saved?.usage?.completionTokens ?? 0;
    const completed = saved?.status === 'completed' || saved?.status === 'capped';
    await mutateUltrateam(live.teamId, (current) => ({
      ...current,
      members: current.members.map((candidate) => {
        if (candidate.name !== name) return candidate;
        const sameSeat = candidate.childConversationId === seat.childConversationId;
        const already = sameSeat ? occupantUsageOf(candidate) : occupantUsageOf(seat);
        const deltaIn = Math.max(0, convInput - already.inputTokens);
        const deltaOut = Math.max(0, convOutput - already.outputTokens);
        const hasUsage = Boolean(candidate.usage || deltaIn > 0 || deltaOut > 0);
        const counted = {
          ...candidate,
          ...(hadTeamTurn ? { turns: (candidate.turns ?? 0) + 1 } : {}),
          ...(hasUsage ? {
            usage: {
              inputTokens: (candidate.usage?.inputTokens ?? 0) + deltaIn,
              outputTokens: (candidate.usage?.outputTokens ?? 0) + deltaOut,
            },
          } : {}),
        };
        if (!sameSeat) return counted;
        return {
          ...counted,
          conversationBegun: true,
          ...(hasUsage ? {
            occupantUsage: {
              inputTokens: already.inputTokens + deltaIn,
              outputTokens: already.outputTokens + deltaOut,
            },
          } : {}),
          ...(hadTeamTurn ? {
            occupantTurns: completed ? occupantTurnsOf(candidate) + 1 : Math.max(1, occupantTurnsOf(candidate)),
            ...(first ? { conversationModel: seat.model ?? '', conversationMachineId: seat.machineId ?? '' } : {}),
            instructionsSeen: seat.instructions ?? '',
          } : {}),
        };
      }),
    }));
    live.team.notify();
    again = await stillWaiting();
    return true;
  };
  if (initialWaiting && !signal.aborted) {
    await finishWaitingLocalTurn(initialWaiting, occupantTurnsOf(initialWaiting) === 0);
  }
  while (!signal.aborted) {
    const wait = again ?? await (await stillWaiting() ? thenGoesOn(waitForWork()) : waitForWork());
    again = undefined;
    if (wait.reason === 'aborted' || signal.aborted) return;
    if (wait.reason === 'done') return;
    const record = await loadUltrateam(live.teamId);
    if (!record || ['finished', 'stopped', 'failed'].includes(record.status)) return;
    if (record.status === 'paused') { await holdWhilePaused(); continue; }
    let member = record.members.find((candidate) => candidate.name === name);
    if (!member || member.stopped || member.outside || member.retired || member.failed) return;
    const change = seatChange(member);
    if (change) member = (await giveSeatFreshAgent(live.teamId, name, change))?.members.find((candidate) => candidate.name === name) ?? member;
    const first = occupantTurnsOf(member) === 0;
    const seat = member;
    if (await finishWaitingLocalTurn(seat, first)) continue;
    const turn: RunningTurn = { end: new AbortController(), ...(seat.machineId ? { machineId: seat.machineId } : {}) };
    live.busy.set(name, turn);
    tellChange('teams');
    const alreadyTalked = !seat.machineId && first && !seat.conversationBegun
      && Boolean((await loadConversationState(seat.childConversationId).catch(() => undefined))?.messages?.length);
    const result = await runTurn(live, record, seat, handle, wait, first, !first || Boolean(seat.conversationBegun) || alreadyTalked, AbortSignal.any([signal, turn.end.signal])).finally(() => {
      if (live.busy.get(name) === turn) live.busy.delete(name);
      tellChange('teams');
    });
    const taskChanged = turn.end.signal.aborted && result.status !== 'completed';
    if (!taskChanged && result.status === 'failed' && 'unreachable' in result && result.unreachable && !signal.aborted) {
      unreachableInARow += 1;
      unreachableSince ??= Date.now();
      if (!toldUnreachable && Date.now() - unreachableSince >= UNREACHABLE_NOTE_MS) {
        toldUnreachable = true;
        await tellMachineOutOfReach(live, seat, unreachableSince, result.error ?? 'The member\'s machine cannot be reached.');
      }
      const pause = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (unreachableInARow - 1));
      const waiting = `${result.error ?? 'The member\'s machine cannot be reached.'} FLUJO tries again by itself in ${Math.round(pause / 1000)} seconds.`;
      await mutateUltrateam(live.teamId, (current) => ({
        ...current,
        members: current.members.map((candidate) => candidate.name === name && candidate.childConversationId === seat.childConversationId ? { ...candidate, ...lastError(waiting, result.unreachable) } : candidate),
      }));
      log.info('An Ultrateam member\'s machine could not be reached; its turn waits for it', { teamId: live.teamId, member: name, pauseMs: pause });
      await thenGoesOn(Promise.race([live.resume.promise, sleep(pause, signal)]));
      again = await stillWaiting();
      continue;
    }
    unreachableInARow = 0;
    unreachableSince = undefined;
    toldUnreachable = false;
    const failed = !taskChanged && (result.status === 'failed' || (result.status === 'cancelled' && Boolean(seat.machineId) && !signal.aborted));
    const error = result.status === 'failed' ? result.error ?? 'The turn failed.' : 'The turn was stopped on the member\'s machine.';
    const savedAfter = !seat.machineId
      ? (getConversationStates().get(seat.childConversationId) ?? await loadConversationState(seat.childConversationId).catch(() => undefined))
      : undefined;
    const updated = await mutateUltrateam(live.teamId, (current) => ({
      ...current,
      members: current.members.map((candidate) => {
        if (candidate.name !== name) return candidate;
        const sameSeat = candidate.childConversationId === seat.childConversationId;
        const already = sameSeat ? occupantUsageOf(candidate) : occupantUsageOf(seat);
        const deltaIn = savedAfter?.usage
          ? Math.max(result.usage?.inputTokens ?? 0, (savedAfter.usage.promptTokens ?? 0) - already.inputTokens)
          : (result.usage?.inputTokens ?? 0);
        const deltaOut = savedAfter?.usage
          ? Math.max(result.usage?.outputTokens ?? 0, (savedAfter.usage.completionTokens ?? 0) - already.outputTokens)
          : (result.usage?.outputTokens ?? 0);
        const nextOccupantUsage = {
          inputTokens: already.inputTokens + deltaIn,
          outputTokens: already.outputTokens + deltaOut,
        };
        const counted = {
          ...candidate,
          turns: (candidate.turns ?? 0) + 1,
          usage: {
            inputTokens: (candidate.usage?.inputTokens ?? 0) + deltaIn,
            outputTokens: (candidate.usage?.outputTokens ?? 0) + deltaOut,
          },
        };
        // A turn of an agent that was replaced meanwhile still counts for the seat, never for the new agent.
        if (!sameSeat) return counted;
        if (taskChanged) return { ...counted, occupantUsage: nextOccupantUsage, occupantTurns: occupantTurnsOf(candidate), conversationBegun: true };
        return {
          ...counted,
          occupantUsage: nextOccupantUsage,
          occupantTurns: occupantTurnsOf(candidate) + (result.status === 'completed' ? 1 : 0),
          ...(first ? { conversationModel: seat.model ?? '', conversationMachineId: seat.machineId ?? '' } : {}),
          instructionsSeen: seat.instructions ?? '',
          ...(failed ? lastError(error) : { lastError: undefined, lastProblem: undefined }),
          failures: failed ? (candidate.failures ?? 0) + 1 : 0,
          ...(failed ? {} : { autoReplaced: undefined, rests: undefined }),
        };
      }),
    }));
    live.team.notify();
    if (signal.aborted) return;
    if (taskChanged) {
      again = await stillWaiting();
      continue;
    }
    if (result.status === 'cancelled' && !failed) {
      // The chat was stopped: the team holds instead of spending more, until the person resumes it.
      await pauseUltrateam(live.teamId, 'chat-stopped');
      await holdWhilePaused();
      continue;
    }
    if (failed) {
      const now = updated?.members.find((candidate) => candidate.name === name);
      const failures = now?.failures ?? 1;
      if (failures >= FAILED_TURNS_IN_A_ROW) {
        if (!now?.autoReplaced) {
          log.warn('An Ultrateam member failed again and again; its seat gets a fresh agent on the same AI', { teamId: live.teamId, member: name, error });
          await giveSeatFreshAgent(live.teamId, name, 'failed', { autoReplaced: true });
          again = await stillWaiting();
          continue;
        }
        await markFailed(live, name, error);
        return;
      }
      const pause = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (failures - 1));
      log.warn('An Ultrateam member\'s turn failed; it is tried again after a pause', { teamId: live.teamId, member: name, pauseMs: pause, error });
      await thenGoesOn(sleep(pause, signal));
      again = await stillWaiting();
    }
  }
}

function noteGoesOn(live: LiveTeam, name: string, goesOn: boolean): void {
  if (goesOn) live.goesOn.add(name);
  else live.goesOn.delete(name);
}

function startLoop(live: LiveTeam, member: UltrateamMemberRecord, waitingOnStart = false): void {
  if (live.loops.has(member.name) || member.outside) return;
  const isGone = Boolean(member.stopped || member.retired);
  noteGoesOn(live, member.name, !isGone && Boolean(member.failed));
  if (isGone || member.failed) return;
  const controller = new AbortController();
  live.loops.set(member.name, controller);
  const run = bindToCurrentWorkspace(() => continueWorkOf(live, () => runForLinkedMachine(live.startedByMachine, () => runMember(live, member.name, controller.signal, waitingOnStart ? member : undefined))));
  const ended = run()
    .catch((error) => log.warn('An Ultrateam member stopped unexpectedly; the next sweep starts it again', { teamId: live.teamId, member: member.name, error }))
    .finally(() => { if (live.loops.get(member.name) === controller) { live.loops.delete(member.name); live.ended.delete(member.name); } });
  live.ended.set(member.name, ended);
}

/** Stops one member's loop and its running turn, waiting (bounded) for the turn to end. */
export async function stopMemberLoop(teamId: string, name: string): Promise<void> {
  const live = liveTeam(teamId);
  if (!live) return;
  const controller = live.loops.get(name);
  const ended = live.ended.get(name);
  controller?.abort();
  live.loops.delete(name);
  live.ended.delete(name);
  if (!ended) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([ended, new Promise<void>((resolve) => { timer = setTimeout(resolve, LOOP_END_WAIT_MS); })]);
  clearTimeout(timer);
}

/** A retired member's board tools go away with it. */
export function releaseMember(teamId: string, name: string): void {
  const live = liveTeam(teamId);
  if (live) releaseMemberToolSet(live, name);
}

async function readResult(team: BesideTeam, teamId: string): Promise<{ result: string; hasFiles: boolean }> {
  const root = team.supervisor();
  const record = await loadUltrateam(teamId);
  const meeting = record?.sink?.kind === 'meeting' ? await getMeeting(record.sink.meetingId).catch(() => null) : null;
  const conversationId = meeting ? chatAbove(meeting) : record?.conversationId;
  const task = await root.call('factory_workflow', { action: 'get', taskId: ULTRATEAM_GOAL_TASK });
  const candidate = task?.candidate;
  if (!candidate) return { result: '', hasFiles: false };
  const parts = [String(candidate.summary ?? '').trim()];
  let shown = parts[0].length;
  const files = await boardFiles(root, candidate.id).catch((error) => { log.warn('The files of a team could not be listed', { teamId, error }); return null; });
  if (!files) parts.push('(The files of this result could not be listed; they are on the team\'s board.)');
  for (const filePath of files ?? []) {
    const bytes = await readBoardFile(root, candidate.id, filePath).catch(() => null);
    if (!bytes) { parts.push(`(${filePath} could not be read; it is on the team's board.)`); continue; }
    const isText = looksLikeText(bytes);
    const fitsHere = isText && shown + bytes.length <= SHOWN_CHARACTERS;
    if (!fitsHere && conversationId) {
      const saved = await writeRunResource({
        conversationId, name: path.posix.basename(filePath), kind: isText ? 'text' : 'blob', mimeType: classifyAttachment(filePath).mimeType,
        idempotencyKey: `ultrateam-result:${teamId}:${candidate.id}:${filePath}`,
        data: { base64: bytes.toString('base64') },
        producedBy: { source: 'capture', toolName: 'ultrateam' },
      }).catch((error) => { log.warn('A file of a team could not be saved for its chat', { teamId, error }); return null; });
      if (saved && !('skipped' in saved)) { parts.push(`--- ${filePath} ---\n${saved.uri}`); continue; }
    }
    if (!isText) { parts.push(`(${filePath} could not be saved here; it is on the team's board.)`); continue; }
    const text = bytes.toString('utf8');
    parts.push(`--- ${filePath} ---\n${text}`);
    shown += text.length;
  }
  return { result: parts.filter(Boolean).join('\n\n'), hasFiles: files === null || files.length > 0 };
}

/** What members hand in lies on the board of the team. Only the chat can put it where the person works. */
async function wordsAboutFiles(conversationId: string | undefined): Promise<string> {
  const folder = conversationId && (await folderOfChat(conversationId).catch((error) => { log.warn('The folder of a chat could not be read for its team', { conversationId, error }); return undefined; }))?.path;
  return folder
    ? ` Handing files in puts them only on the team's board, not into the folder of this chat (${folder}). When the person wants files, first look whether they are there, write each one that is missing or different with its whole content, and say where they are.`
    : '';
}

function completionOf(record: UltrateamRecord, result: string, aboutFiles: string): TeamChatMessage {
  const lead = record.members.find((member) => member.role === 'lead')!;
  const answer = `The team's job was reviewed and accepted. The lead's answer:\n\n${result || '(The lead handed in no text.)'}`;
  return {
    id: `ultrateam-result-${record.teamId}`,
    kind: 'completion',
    senderConversationId: lead.childConversationId,
    senderName: lead.name,
    content: record.sink?.kind === 'meeting' ? answer : `${answer}\n\nWrite the final answer for the person from this.${aboutFiles}`,
    shown: answer,
  };
}

/**
 * What the Fleet map shows of a team. An ended team's is kept in its record once its board was really read, so
 * describing this machine never opens that board again.
 */
export async function ultrateamFleetSummary(record: UltrateamRecord): Promise<UltrateamFleetSummary> {
  if (record.fleetSummary) return record.fleetSummary;
  const { view, boardRead } = await withUltrateamBoard(record.teamId, (team) => readUltrateamSummaryView(record, team, busyUltrateamMembers(record.teamId), runningTestsState));
  const fleetSummary = fleetSummaryOf(view);
  if (boardRead && hasUltrateamEnded(record)) {
    await mutateUltrateam(record.teamId, (current) => hasUltrateamEnded(current) ? { ...current, fleetSummary } : undefined, { keepUpdatedAt: true })
      .catch((error) => log.warn('What the Fleet map shows of an ended team could not be saved; the next look at the map tries again', { teamId: record.teamId, error }));
  }
  return fleetSummary;
}

async function keepFleetSummary(record: UltrateamRecord | null): Promise<void> {
  if (record) await ultrateamFleetSummary(record).catch((error) => log.warn('The board of an ended team could not be read for the Fleet map; the next look at the map tries again', { teamId: record.teamId, error }));
}

async function finish(live: LiveTeam): Promise<void> {
  if (!live.finishing) {
    live.accepted = false;
    const finishing = (async () => {
      await reconcileSavedLocalUsage(live.teamId);
      const { result, hasFiles } = await readResult(live.team, live.teamId);
      const aboutFiles = hasFiles ? await wordsAboutFiles((await loadUltrateam(live.teamId))?.conversationId) : '';
      // The answer is saved as undelivered together with the team's end, so a restart in between still delivers it.
      const record = await mutateUltrateam(live.teamId, (current) => current.status === 'finished' ? undefined
        : { ...current, status: 'finished', finishedAt: Date.now(), result, outbox: [...(current.outbox ?? []), completionOf(current, result, aboutFiles)] });
      const answer = record?.outbox?.find((message) => message.kind === 'completion');
      if (record && answer) await deliverTeamMessageToChat(record, answer);
      void letTeamEnd(live);
    })();
    live.finishing = finishing.catch((error) => {
      live.finishing = undefined;
      live.accepted = true;
      log.warn('Could not finish the team from its accepted work; the next sweep tries again', { teamId: live.teamId, error });
    });
  }
  await live.finishing;
}

/** Ends the turn of a member whose work ended with a change of its task; it goes on with what the board says now. */
async function endTurn(live: LiveTeam, name: string): Promise<void> {
  live.busy.get(name)?.end.abort();
  const before = await loadUltrateam(live.teamId);
  if (!before?.members.some((member) => member.name === name && member.outside)) return;
  await stopOutsideWorker(live.teamId, name);
  const record = await loadUltrateam(live.teamId);
  if (record?.status === 'working') await startOutsideMembers(live, record);
}

/** Keeps how many tasks are done, for the places that show it without opening the board. One count at a time. */
function countTasks(live: LiveTeam): Promise<void> {
  live.hasToCount = true;
  return live.counting ??= (async () => {
    while (live.hasToCount) {
      live.hasToCount = false;
      const { tasks } = await live.team.overview();
      const now = { done: tasks.filter(({ status }) => isDoneOnBoard(status)).length, total: tasks.filter(({ status }) => status !== 'cancelled').length };
      await mutateUltrateam(live.teamId, (current) => isEqual(current.tasks, now) ? undefined : { ...current, tasks: now }, { keepUpdatedAt: true });
    }
  })()
    .catch((error) => log.warn('The tasks of a team could not be counted; its next step counts them again', { teamId: live.teamId, error }))
    .finally(() => { live.counting = undefined; });
}

/** Messages to root (the chat) go into the chat; everything is kept for the team card. */
function onBatch(live: LiveTeam, batch: TeamBatch): void {
  tellChange('teams');
  const workEnded = new Set<string>();
  let hasMoved = false;
  live.recent.push(...batch.events);
  if (live.recent.length > RECENT_EVENTS) live.recent.splice(0, live.recent.length - RECENT_EVENTS);
  void executionEventBus.announce(live.conversationId, { type: 'team:update', teamId: live.teamId });
  for (const event of batch.events) {
    if (event.topic === 'task' || event.topic === 'review') hasMoved = true;
    if (event.topic === 'review' && event.type === 'review_recorded') live.gates.look();
    if (event.topic === 'team' && event.type === 'resumed') live.gates.lookAgain();
    if (event.topic === 'task' && event.type === 'task_changed') {
      live.gates.look();
      if (event.agentId && event.details.ended && event.details.by !== event.agentId) workEnded.add(event.agentId);
    }
    if (event.topic === 'review' && event.type === 'candidate_accepted' && event.taskId === ULTRATEAM_GOAL_TASK) void bindToCurrentWorkspace(() => finish(live))();
    if (event.topic === 'message' && event.type === 'message_sent' && event.to === 'root') void bindToCurrentWorkspace(() => forwardToChat(live, event))();
  }
  if (hasMoved) void bindToCurrentWorkspace(() => countTasks(live))();
  for (const name of workEnded) {
    void bindToCurrentWorkspace(() => endTurn(live, name))()
      .catch((error) => log.warn('A member could not be stopped after its task changed; what it hands in for the old text does not count', { teamId: live.teamId, member: name, error }));
  }
}

async function forwardToChat(live: LiveTeam, event: Extract<TeamEvent, { type: 'message_sent' }>): Promise<void> {
  const record = await loadUltrateam(live.teamId);
  if (!record || record.status !== 'working') return;
  const sender = record.members.find((member) => member.name === event.from);
  // Only the participant who started the team in its own turn has the tool to answer it.
  const canAnswer = record.sink?.kind !== 'meeting' || Boolean(record.sink.requestedByParticipantId);
  await deliverTeamMessageToChat(record, {
    id: `ultrateam-message-${record.teamId}-${event.messageId}`,
    kind: 'message',
    senderConversationId: sender?.childConversationId ?? record.conversationId,
    senderName: sender?.name ?? event.from,
    shown: event.text,
    content: `${event.kind ? `(${event.kind}) ` : ''}${event.text}${canAnswer ? `\n\nAnswer with team_message (teamId ${record.teamId}, recipient ${event.from}${event.messageId ? `, replyTo ${event.messageId}` : ''}).` : ''}`,
  });
  await live.team.supervisor().call('factory_inbox', { markRead: [event.messageId] }).catch(() => undefined);
}

/**
 * After the whole job is accepted every member is done: each loop ends once its running turn (if any) ends, and only
 * then the team lets go of its board and tools, so no turn is cut off.
 */
async function letTeamEnd(live: LiveTeam): Promise<void> {
  await Promise.allSettled([...live.ended.values()]);
  await keepFleetSummary(await loadUltrateam(live.teamId).catch(() => null));
  stopLive(live);
}

function abortLoops(live: LiveTeam): void {
  live.gates.stop();
  for (const controller of live.loops.values()) controller.abort();
}

function stopLive(live: LiveTeam): void {
  if (liveTeam(live.teamId) !== live) return;
  abortLoops(live);
  live.loops.clear();
  for (const name of [...live.toolSets.keys()]) releaseMemberToolSet(live, name);
  for (const release of live.release.splice(0)) { try { release(); } catch { /* best effort */ } }
  void live.team.close();
  liveTeams().delete(liveKey(live.teamId));
}

/** Starts (or, after a restart, picks up) the runner of one saved team. Safe to call any number of times. */
export async function ensureUltrateamRunning(record: UltrateamRecord): Promise<void> {
  if (hasUltrateamEnded(record)) return;
  tellChatOfTeam(record);
  let live = liveTeam(record.teamId);
  const wasLive = Boolean(live);
  const pickedUpWaiting = new Set<string>();
  if (!live) {
    const team = openBoard(record.teamId);
    live = {
      teamId: record.teamId, conversationId: record.conversationId, team, loops: new Map(), ended: new Map(), busy: new Map(), goesOn: new Set(), isPaused: false, toldAboutRetired: new Set(), toolSets: new Map(), release: [], recent: [], resume: openGate(),
      gates: new TeamGates(record, team, () => pauseUltrateam(record.teamId, 'chat-stopped')),
      startedByMachine: record.startedByMachine,
      startedBy: record.startedBy,
    };
    liveTeams().set(liveKey(record.teamId), live);
    const current = live;
    // The card shows what happened before a restart too: the board keeps every event.
    const before = await team.events({ last: RECENT_EVENTS })
      .catch((error) => { log.warn('What a team said before could not be read; its card starts with what comes now', { teamId: record.teamId, error }); return undefined; });
    current.recent.push(...before?.events ?? []);
    // A helper turn FLUJO picks up again after a restart needs its member's tools before the member's loop starts.
    for (const member of record.members) {
      if (!member.outside && !member.retired) {
        await ensureMemberToolSet(current, member.name);
        if (!member.machineId && await memberWaitsOrRuns(member.childConversationId)) pickedUpWaiting.add(member.name);
      }
    }
    current.release.push(team.subscribe(bindToCurrentWorkspace((batch: TeamBatch) => onBatch(current, batch)), { after: before?.cursor }));
    // The job may have been accepted, or its text changed, just before FLUJO was closed.
    const goal = await team.supervisor().call('factory_workflow', { action: 'get', taskId: ULTRATEAM_GOAL_TASK }).catch(() => null);
    if (goal?.changedAt) await keepUltrateamGoal(record.teamId, goal.problem);
    await reconcileSavedLocalUsage(record.teamId);
    if (goal?.status === 'accepted') { await finish(current); return; }
    void countTasks(current);
  }
  live.isPaused = record.status === 'paused';
  if (record.status === 'working' && live.accepted) { await finish(live); return; }
  if (record.status === 'working') {
    const startsNewLoops = record.members.some((member) => !member.outside && !member.retired && !live.loops.has(member.name));
    if (wasLive && startsNewLoops) await reconcileSavedLocalUsage(record.teamId);
    const latest = (!wasLive || startsNewLoops ? await loadUltrateam(record.teamId) : null) ?? record;
    const current = await healFailedMembers(latest);
    for (const member of current.members) {
      const waiting = pickedUpWaiting.has(member.name)
        || (wasLive && !live.loops.has(member.name) && !member.outside && !member.retired && !member.machineId && await memberWaitsOrRuns(member.childConversationId));
      startLoop(live, member, waiting);
    }
    await startOutsideMembers(live, current);
    await tellLeadAboutRetiredWork(live, current);
    live.gates.look();
  }
}

/** A member that rested after failing again and again tries again by itself (its failures start from zero). */
async function healFailedMembers(record: UltrateamRecord): Promise<UltrateamRecord> {
  const rested = (member: UltrateamMemberRecord) => Boolean(member.failed) && Date.now() - member.failed!.at >= (member.failed!.restMs ?? FAILED_REST_MS);
  if (!record.members.some(rested)) return record;
  const healed = await mutateUltrateam(record.teamId, (current) => current.members.some(rested)
    ? { ...current, members: current.members.map((member) => rested(member) ? { ...member, failed: undefined, failures: 0 } : member) }
    : undefined);
  log.info('Ultrateam members that failed again and again try again after their rest', { teamId: record.teamId, members: record.members.filter(rested).map((member) => member.name) });
  return healed ?? record;
}

/** Work still given to a member who left the team would never be done: the lead hears of each such task once. */
async function tellLeadAboutRetiredWork(live: LiveTeam, record: UltrateamRecord): Promise<void> {
  const retired = new Set(record.members.filter((member) => member.retired).map((member) => member.name));
  const lead = record.members.find((member) => member.role === 'lead');
  if (retired.size === 0 || !lead) return;
  const listed = await live.team.supervisor().call('factory_workflow', { action: 'list' }).catch(() => null) as { tasks?: Array<{ taskId: string; assignee: string | null; status: string }> } | null;
  for (const task of listed?.tasks ?? []) {
    if (!task.assignee || !retired.has(task.assignee) || CLOSED_TASKS.has(task.status) || live.toldAboutRetired.has(task.taskId)) continue;
    live.toldAboutRetired.add(task.taskId);
    await live.team.supervisor().call('factory_message', {
      recipient: lead.name, kind: 'progress',
      text: `${task.taskId} is still given to ${task.assignee}, who left the team, so nobody will do it. Give it to a builder who is on the team with factory_change_task (factory_status shows who).`,
    }).catch((error) => log.warn('Could not tell the lead about work given to a member who left', { teamId: live.teamId, taskId: task.taskId, error }));
  }
}

async function startOutsideMembers(live: LiveTeam, record: UltrateamRecord): Promise<void> {
  const root = live.team.supervisor();
  const workers = ((await root.call('factory_workers', { lines: 1 }).catch(() => ({ workers: [] }))).workers ?? []) as Array<{ agentId: string; state: string }>;
  const inState = (...states: string[]) => new Set(workers.filter((worker) => states.includes(worker.state)).map((worker) => worker.agentId));
  const atWork = inState('starting', 'running');
  const running = inState('starting', 'running', 'waiting');
  for (const member of record.members) {
    if (!member.outside) continue;
    noteGoesOn(live, member.name, atWork.has(member.name));
    if (member.stopped || member.retired || running.has(member.name)) continue;
    try {
      const refusal = await continueWorkOf(record, outsideMembersRefusal);
      if (refusal) throw new Error(refusal);
      await mkdir(member.outside.folder, { recursive: true });
      await root.call('factory_start_worker', {
        agentId: member.name, provider: member.outside.program, cwd: member.outside.folder,
        ...(member.instructions ? { instructions: member.instructions } : {}),
        ...(member.model ? { model: member.model } : {}),
      });
      noteGoesOn(live, member.name, true);
    } catch (error) {
      await mutateUltrateam(record.teamId, (current) => ({ ...current, members: current.members.map((candidate) => candidate.name === member.name ? { ...candidate, ...lastError(error instanceof Error ? error.message : String(error)) } : candidate) }));
    }
  }
}

/** Stops an outside member's worker (Claude Code or Codex on this computer). */
export async function stopOutsideWorker(teamId: string, name: string): Promise<void> {
  await withUltrateamBoard(teamId, (team) => team.supervisor().call('factory_stop_worker', { agentId: name })).catch(() => undefined);
}

/** Creates the team's board, gives the lead the whole job and starts every member. */
export async function startUltrateam(
  conversationId: string,
  team: UltrateamProposal,
  options: { title?: string; sink?: UltrateamSink; meetingBefore?: MeetingBefore } = {},
): Promise<UltrateamRecord> {
  const teamId = `team-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
  await mkdir(ultrateamDirectory(teamId), { recursive: true });
  const board = openBoard(teamId);
  try {
    // Budget-only growth: the team can take on builders while it works, with no fixed ceiling (#1889).
    await board.create({ mission: team.goal, agents: factoryAgentsFor(team), growthMode: 'budget-only' });
    const lead = team.members.find((member) => member.role === 'lead')!;
    await board.supervisor().call('factory_assign', {
      taskId: ULTRATEAM_GOAL_TASK,
      assignee: lead.name,
      problem: team.goal,
      acceptance: team.checklist?.length ? `Every part is done: ${team.checklist.join('; ')}.` : goalAcceptance(team.goal),
      verificationPolicy: { mode: 'review-only', reason: 'The team\'s reviewer judges the work against the goal.' },
      ...(team.checklist?.length ? { checklist: team.checklist } : {}),
    });
  } finally { await board.close(); }
  const now = Date.now();
  const record: UltrateamRecord = {
    teamId, conversationId, ...(options.sink ? { sink: options.sink } : {}), goal: team.goal, ...(team.checklist ? { checklist: team.checklist } : {}), ...(options.title ? { title: options.title } : {}),
    status: 'working',
    members: team.members.map((member) => ({ ...member, childConversationId: randomUUID(), turns: 0, occupantTurns: 0 })),
    createdAt: now, updatedAt: now,
    ...(linkedMachineMark() ? { startedByMachine: linkedMachineMark() } : {}),
    ...(currentStarter() ? { startedBy: currentStarter() } : {}),
  };
  await createUltrateamRecord(record);
  const { sink } = record;
  await ensureUltrateamRunning(sink?.kind === 'meeting' ? await pauseTeamOfStoppedMeeting(record, sink, options.meetingBefore) : record);
  if (sink?.kind !== 'meeting') return record;
  // Stop may also have come before the team's runner was there to be told.
  const started = (await loadUltrateam(teamId)) ?? record;
  if (started.status === 'paused' && started.pausedBy === 'chat-stopped') await endRunningTurns(started);
  return started;
}

export async function pauseUltrateam(teamId: string, by: 'person' | 'chat-stopped' = 'person'): Promise<UltrateamRecord | null> {
  const record = await mutateUltrateam(teamId, (current) => current.status === 'working' ? { ...current, status: 'paused', pausedBy: by, resumePending: undefined } : undefined);
  if (record?.status === 'paused') await pauseBoard(teamId);
  return record;
}

async function pauseBoard(teamId: string): Promise<void> {
  await liveTeam(teamId)?.team.supervisor().call('factory_pause').catch(() => undefined);
}

/** Lets no turn of a paused team go on. */
async function endRunningTurns(record: UltrateamRecord): Promise<void> {
  await pauseBoard(record.teamId);
  const live = liveTeam(record.teamId);
  if (!live) return;
  for (const member of record.members) if (member.outside) await stopOutsideWorker(record.teamId, member.name);
  for (const controller of live.loops.values()) controller.abort();
  live.loops.clear();
}

/** Pauses a team at work and ends the turns running now; resuming it starts its members again. */
export async function holdUltrateam(teamId: string, pausedBy: 'chat-stopped' | 'chat-deleted' = 'chat-stopped'): Promise<void> {
  if ((await loadUltrateam(teamId))?.status !== 'working') return;
  const record = await mutateUltrateam(teamId, (current) => current.status === 'working' ? { ...current, status: 'paused', pausedBy, resumePending: undefined } : undefined);
  if (record?.status === 'paused') await endRunningTurns(record);
}

/** A paused or stopped team goes on where it was: its board has everything its members did. */
export async function resumeUltrateam(teamId: string): Promise<UltrateamRecord | null> {
  const record = await mutateUltrateam(teamId, (current) => ['paused', 'stopped', 'failed'].includes(current.status)
    ? { ...current, status: 'working', pausedBy: undefined, finishedAt: undefined, fleetSummary: undefined, resumedAt: Date.now(), resumePending: true } : undefined);
  if (record?.status === 'working') await afterEarlierStops(teamId, () => letTeamGoOn(record));
  return record;
}

/** Continue in a meeting lets a team go on that Stop paused. A Stop that comes meanwhile wins. */
export async function resumeTeamOfContinuedMeeting(teamId: string, meetingId: string): Promise<void> {
  const record = await unpauseTeamOfContinuedMeeting(teamId, meetingId);
  if (!record) return;
  // Outside the meeting's lock: a team whose job was accepted meanwhile brings its answer into the meeting here.
  await letTeamGoOn(record);
  await withMeetingControlLock(meetingId, async () => {
    const now = await loadUltrateam(teamId);
    if (now?.status === 'paused' && now.pausedBy === 'chat-stopped') await endRunningTurns(now);
  });
}

export function wakeUltrateamMembers(teamId: string): void {
  const live = liveTeam(teamId);
  if (!live) return;
  const gate = live.resume;
  live.resume = openGate();
  gate.open();
}

export function wakeWaitingUltrateamMembers(): void {
  for (const live of liveTeams().values()) {
    if (live.isPaused || live.goesOn.size === 0) continue;
    const gate = live.resume;
    live.resume = openGate();
    gate.open();
  }
}

async function letTeamGoOn(record: UltrateamRecord): Promise<void> {
  // Stop in the chat leaves its idle state marked stopped until its next run; the person resuming the team lifts
  // that mark, or every member would be stopped again at once.
  const chat = getConversationStates().get(record.conversationId);
  if (chat?.isCancelled && !['running', 'awaiting_tool_approval', 'paused_debug'].includes(chat.status ?? '')) chat.isCancelled = false;
  await ensureUltrateamRunning(record);
  const live = liveTeam(record.teamId);
  if (live) {
    await live.team.supervisor().call('factory_resume');
    await mutateUltrateam(record.teamId, (current) => current.status === 'working' && current.resumePending
      ? { ...current, resumePending: undefined }
      : undefined);
    wakeUltrateamMembers(record.teamId);
  }
}

export async function stopUltrateamMember(teamId: string, name: string): Promise<UltrateamRecord | null> {
  const record = await mutateUltrateam(teamId, (current) => ({ ...current, members: current.members.map((member) => member.name === name ? { ...member, stopped: true } : member) }));
  const live = liveTeam(teamId);
  live?.loops.get(name)?.abort();
  const member = record?.members.find((candidate) => candidate.name === name);
  if (live && member?.outside) await live.team.supervisor().call('factory_stop_worker', { agentId: name }).catch(() => undefined);
  return record;
}

/** Stop and Go on, one after the other: a team that goes on begins once the turns that Stop ended are over. */
function afterEarlierStops<T>(teamId: string, task: () => Promise<T>): Promise<T> {
  return oneAfterTheOther(host.__flujoUltrateamStops ??= new Map<string, Promise<unknown>>(), liveKey(teamId), task);
}

async function loopsEnd(live: LiveTeam): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([Promise.allSettled([...live.ended.values()]), new Promise<void>((resolve) => { timer = setTimeout(resolve, LOOP_END_WAIT_MS); })]);
  clearTimeout(timer);
}

export async function stopUltrateam(teamId: string): Promise<UltrateamRecord | null> {
  await reconcileSavedLocalUsage(teamId);
  const record = await mutateUltrateam(teamId, (current) => ['finished', 'stopped'].includes(current.status) ? undefined : { ...current, status: 'stopped', finishedAt: Date.now() });
  if (record?.status === 'stopped') {
    for (const member of record.members) {
      if (member.outside || member.machineId) continue;
      const saved = await loadConversationState(member.childConversationId).catch(() => undefined);
      if (saved?.status === 'awaiting_tool_approval' && !isConversationExecutionLocked(member.childConversationId)) {
        await stopConversationRun(member.childConversationId, saved, member.childConversationId).catch(() => undefined);
      }
    }
  }
  const live = liveTeam(teamId);
  if (!live || record?.status !== 'stopped') return record;
  await afterEarlierStops(teamId, async () => {
    abortLoops(live);
    for (const member of record.members) if (member.outside) await live.team.supervisor().call('factory_stop_worker', { agentId: member.name }).catch(() => undefined);
    await keepFleetSummary(record);
    stopLive(live);
  });
  void afterEarlierStops(teamId, () => loopsEnd(live));
  return record;
}

/**
 * Whoever has a say in what a team does has it from then on, as with an automation: its members work with the rights of
 * that person, never on what somebody else says with rights only another one has. They go on where they were.
 */
export async function letTeamWorkForWhoeverAsks(record: UltrateamRecord): Promise<UltrateamRecord> {
  const { startedBy, linkedMachine } = whoseWorkNow();
  if (!isForSomebodyElse({ startedBy, linkedMachine }, whoseSavedWork(record))) return record;
  const changed = await mutateUltrateam(record.teamId, (current) => ({ ...current, startedBy, startedByMachine: limitedMachine(linkedMachine) ?? current.startedByMachine }));
  await afterEarlierStops(record.teamId, async () => {
    const live = liveTeam(record.teamId);
    const now = await loadUltrateam(record.teamId);
    if (!live || !now || (live.startedBy === now.startedBy && live.startedByMachine === now.startedByMachine)) return;
    abortLoops(live);
    for (const member of now.members) if (member.outside) await stopOutsideWorker(now.teamId, member.name);
    await loopsEnd(live);
    stopLive(live);
    await ensureUltrateamRunning(now);
  });
  return changed ?? record;
}

async function ordinaryTeamsOfChat(conversationId: string): Promise<UltrateamRecord[]> {
  return (await listUltrateams((team) => team.open && team.conversationId === conversationId)).filter(({ sink }) => sink?.kind !== 'meeting');
}

/**
 * Stop in a chat also stops what its teams do. They go on when the person says so. When only a part of the chat goes
 * away, that ends the teams started in it (`startedSince`), and one from before works on.
 */
export async function holdTeamsOfChat(conversationId: string, startedSince = 0): Promise<string[]> {
  const teams = (await ordinaryTeamsOfChat(conversationId)).filter(({ createdAt }) => createdAt >= startedSince);
  const working = teams.filter(({ status }) => status === 'working').map(({ teamId }) => teamId);
  await Promise.all(teams.map(({ teamId }) => holdUltrateam(teamId)));
  return working;
}

export async function resumeTeamsOnUndo(conversationId: string, teamIds: readonly string[] | undefined): Promise<void> {
  if (!teamIds?.length) return;
  const wanted = new Set(teamIds);
  const teams = (await ordinaryTeamsOfChat(conversationId))
    .filter(({ teamId, status, pausedBy }) => wanted.has(teamId) && status === 'paused' && pausedBy === 'chat-stopped');
  await Promise.all(teams.map(({ teamId }) => resumeUltrateam(teamId)));
}

export async function holdTeamsOfDeletedChat(conversationId: string): Promise<void> {
  await Promise.all((await ordinaryTeamsOfChat(conversationId)).map(({ teamId }) => holdUltrateam(teamId, 'chat-deleted')));
}

export async function resumeTeamsOfRestoredChat(conversationId: string): Promise<void> {
  const teams = (await ordinaryTeamsOfChat(conversationId)).filter(({ status, pausedBy }) => status === 'paused' && pausedBy === 'chat-deleted');
  await Promise.all(teams.map(({ teamId }) => resumeUltrateam(teamId)));
}

export async function deleteUltrateamsOfChat(conversationId: string): Promise<void> {
  const records = await listUltrateams((team) => team.conversationId === conversationId);
  for (const { teamId } of records) {
    await stopUltrateam(teamId);
    await retryTransientFileOperation(() => rm(ultrateamDirectory(teamId), { recursive: true, force: true }), { label: 'team-delete' });
    await deleteUltrateamRecord(teamId);
  }
}

/** The latest board events, for the team card and the page Machines: kept while the team runs, read from its board after. */
export async function recentUltrateamEvents(teamId: string, team?: BesideTeam): Promise<TeamEvent[]> {
  const live = liveTeam(teamId);
  if (live) return [...live.recent];
  if (!team) return withUltrateamBoard(teamId, (opened) => recentUltrateamEvents(teamId, opened));
  return (await team.events({ last: RECENT_EVENTS })).events;
}

/** Members whose turn is running right now. */
export function busyUltrateamMembers(teamId: string): Set<string> {
  return new Set(liveTeam(teamId)?.busy.keys() ?? []);
}

/** The machine a member's running turn runs on (undefined: no turn runs, or it runs on this machine). */
export function runningTurnMachine(teamId: string, name: string): string | undefined {
  return liveTeam(teamId)?.busy.get(name)?.machineId;
}

/** What happens right now with the tests of a task that waits for them ("waiting" while the team does not run here). */
export function runningTestsState(teamId: string, task: GatedTask): ReturnType<TeamGates['stateOf']> {
  return liveTeam(teamId)?.gates.stateOf(task) ?? 'waiting';
}

/** A team's board, read and written beside the thread that answers everybody: on a slow disk each look at it takes a while (#1972). */
function openBoard(teamId: string): BesideTeam {
  return new BesideTeam(ultrateamBoardPath(teamId), { cwd: path.join(ultrateamDirectory(teamId), 'work') });
}

/** Runs `read` on a team's board: the live one, or one opened just for this and closed after. */
export async function withUltrateamBoard<T>(teamId: string, read: (team: BesideTeam) => Promise<T>): Promise<T> {
  const live = liveTeam(teamId);
  if (live) return read(live.team);
  const team = openBoard(teamId);
  try { return await read(team); } finally { await team.close(); }
}

/** Whether any team of this FLUJO works in a way that no run here shows: on another machine, with its tests, or soon again by itself. */
export function isAnyTeamAtWork(): boolean {
  return [...liveTeams().values()].some(({ busy, gates, goesOn, isPaused }) =>
    [...busy.values()].some(({ machineId }) => machineId !== undefined) || gates.isAtWork() || (!isPaused && goesOn.size > 0));
}

export function isUltrateamLive(teamId: string): boolean {
  return liveTeams().has(liveKey(teamId));
}

/** Pauses a team that Stop in its meeting should have paused. The lock keeps Continue from passing in between. */
async function pauseWhenMissedByStop(teamId: string, meetingId: string): Promise<void> {
  if (!await wasMissedByStop(teamId, meetingId)) return;
  await withMeetingControlLock(meetingId, async () => {
    if (await wasMissedByStop(teamId, meetingId)) await holdUltrateam(teamId);
  });
}

/** Picks up every working or paused team of the current workspace (after a restart, or a runner that ended). */
export async function sweepUltrateams(): Promise<void> {
  let deleted: Awaited<ReturnType<typeof deletedConversations>> | undefined;
  for (const record of await listUltrateams((team) => team.open)) {
    try {
      if (record.sink?.kind !== 'meeting') {
        deleted ??= await deletedConversations();
        if (deleted.has(record.conversationId)) { await holdTeamsOfDeletedChat(record.conversationId); continue; }
        if (record.status === 'paused' && record.pausedBy === 'chat-deleted') await resumeTeamsOfRestoredChat(record.conversationId);
      }
      let current = (await loadUltrateam(record.teamId)) ?? record;
      if (current.outbox?.length) await flushTeamOutbox(current);
      if (!['working', 'paused'].includes(current.status)) continue;
      if (current.sink?.kind !== 'meeting') {
        if (current.resumePending) await afterEarlierStops(current.teamId, () => letTeamGoOn(current));
        else await ensureUltrateamRunning(current);
        continue;
      }
      const meetingId = current.sink.meetingId;
      if (await isMeetingGone(meetingId)) { await stopUltrateam(current.teamId); continue; }
      if (current.resumePending) {
        await pauseWhenMissedByStop(current.teamId, meetingId);
        current = (await loadUltrateam(current.teamId)) ?? current;
        if (current.resumePending) await afterEarlierStops(current.teamId, () => letTeamGoOn(current));
      }
      if (current.status === 'paused' && current.pausedBy === 'chat-stopped') {
        await resumeTeamOfContinuedMeeting(current.teamId, meetingId);
      }
      await pauseWhenMissedByStop(current.teamId, meetingId);
      await ensureUltrateamRunning((await loadUltrateam(current.teamId)) ?? current);
    } catch (error) { log.warn('Could not pick up an Ultrateam; the next sweep tries again', { teamId: record.teamId, error }); }
  }
}
