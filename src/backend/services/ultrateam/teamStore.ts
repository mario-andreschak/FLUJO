import path from 'path';
import { noteTeamOfChat } from '@/backend/execution/flow/teamsOfChats';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import type { FleetErrorCode, FleetSwarmSummary } from '@/shared/types/fleet';
import { HeldCollection } from '@/utils/storage/heldRecords';
import { getWorkspaceDataDir, workspaceCacheKey } from '@/utils/workspace';
import type { UltrateamChangeMaker, UltrateamSink } from '@/shared/types/ultrateam';
import type { UltrateamMember } from './teamSpec';
import { oneAfterTheOther } from '@/utils/oneAfterTheOther';

export type { UltrateamSink } from '@/shared/types/ultrateam';

/**
 * Saved Ultrateams (#1706 step 5). The record says which chat a team belongs
 * to, who is in it and where it stands; the FACTORY board next to it holds the
 * work itself (tasks, reviews, messages, checklists). Both survive a restart:
 * on start-up every team that was working goes on.
 */

export type UltrateamStatus = 'working' | 'paused' | 'finished' | 'stopped' | 'failed';
export type UltrateamFleetSummary = Omit<FleetSwarmSummary, 'machineId' | 'workspace' | 'updatedAt'>;

/** An agent that sat in a member's seat before its current one (#1880). */
export interface UltrateamFormerOccupant {
  childConversationId: string;
  model?: string;
  machineId?: string;
  turns: number;
  endedAt: number;
  reason: UltrateamReplaceReason;
}

export type UltrateamReplaceReason = 'replaced' | 'failed' | 'model-changed' | 'machine-changed';

/**
 * One member: a seat on the board (its agent id, which owns its tasks) and the
 * agent sitting in it now (a child conversation). Replacing the member gives the
 * seat a fresh agent, so the seat's tasks go on (#1880).
 */
export interface UltrateamMemberRecord extends UltrateamMember {
  /** The current agent's own child conversation, the same for every turn it takes. */
  childConversationId: string;
  stopped?: boolean;
  /** Every turn the seat took, across all its agents. */
  turns?: number;
  /** Turns of the current agent; 0 means its next turn is its first. Older records count `turns` instead. */
  occupantTurns?: number;
  /** The AI and machine the current agent's conversation was started with; a change gives the seat a fresh agent. */
  conversationModel?: string;
  conversationMachineId?: string;
  /** The current agent's first turn ended early because its task changed: the next one goes on in the same conversation. */
  conversationBegun?: boolean;
  /** The instructions the current agent was last given; a change is passed on at its next turn. */
  instructionsSeen?: string;
  usage?: { inputTokens: number; outputTokens: number };
  occupantUsage?: { inputTokens: number; outputTokens: number };
  lastError?: string;
  /** The code of the last error, where the person gets words of their own for it. */
  lastProblem?: FleetErrorCode;
  /** Failed turns in a row; a working turn resets it. */
  failures?: number;
  /** The seat already got one automatic fresh agent during this run of failures. */
  autoReplaced?: boolean;
  /** Set when the member rests after failing again and again, for `restMs`; replacing it lifts this. */
  failed?: { at: number; error: string; restMs?: number };
  /** Rests in a row during this run of failures: each is twice as long, and only the first is told in the chat. */
  rests?: number;
  /** The member left the team (it owned no open work). */
  retired?: boolean;
  formerOccupants?: UltrateamFormerOccupant[];
}

/** A message from the team to its chat that waits to be delivered. */
export interface TeamChatMessage {
  id: string;
  kind: 'message' | 'completion';
  senderConversationId: string;
  senderName: string;
  content: string;
  shown?: string;
}

export type TestAnswer = 'yes' | 'no' | 'nobody to ask';

export interface UltrateamRecord {
  teamId: string;
  conversationId: string;
  /** Pluggable destination: ordinary chat (default) or a multi-agent meeting / consult. */
  sink?: UltrateamSink;
  /** A short name for a team started without a chat command (POST /api/ultrateam). */
  title?: string;
  goal: string;
  checklist?: string[];
  status: UltrateamStatus;
  members: UltrateamMemberRecord[];
  createdAt: number;
  updatedAt: number;
  finishedAt?: number;
  /** The lead's accepted answer, once the reviewer accepted the whole job. */
  /** Tasks on its board that count, and those of them that are done. */
  tasks?: { done: number; total: number };
  result?: string;
  error?: string;
  /** Why the team is paused: by the person, or because the chat was stopped. */
  pausedBy?: 'person' | 'chat-stopped' | 'chat-deleted';
  /** When it last went on after a pause; tells a team resumed after a Stop from one that Stop missed. */
  resumedAt?: number;
  /** The saved team is working again, but its board still needs the matching resume call. */
  resumePending?: boolean;
  /** Messages to the chat that could not be delivered yet; the sweep tries again. */
  outbox?: TeamChatMessage[];
  /** The mark of the linked machine whose call started the team (#1894): its members' turns run as that machine's work. */
  startedByMachine?: string;
  /** The person who started the team or last had a say in it: its members, its tests and its messages to the chat work for them. */
  startedBy?: string;
  /** What the person said to the tests of the team, by hand-in and test, and how often each was asked. */
  testAnswers?: Record<string, { answer?: TestAnswer; asked: number }>;
  /** The board task reserved for each Add task request, so a lost answer can be retried without adding the work twice. */
  taskAddOperations?: Record<string, { taskId: string; name: string; problem: string }>;
  /** Who from outside the team made a change of a task (taskChanges.ts), by task and change. */
  taskChangeMakers?: Record<string, UltrateamChangeMaker>;
  /** What the Fleet map shows of an ended team, so its board is never opened for that again. */
  fleetSummary?: UltrateamFleetSummary;
}

export const hasUltrateamEnded = (record: Pick<UltrateamRecord, 'status'>): boolean => !['working', 'paused'].includes(record.status);

export { ULTRATEAM_GOAL_TASK } from '@/shared/types/ultrateam';

const teams = new HeldCollection<UltrateamRecord>('ultrateams', 'team', (record) => record.teamId);

/** The folder of one team: its FACTORY board and its members' work folders. */
export function ultrateamDirectory(teamId: string): string {
  return path.join(getWorkspaceDataDir(), 'ultrateam', teamId);
}

export function ultrateamBoardPath(teamId: string): string {
  return path.join(ultrateamDirectory(teamId), 'board.sqlite');
}

export async function loadUltrateam(teamId: string): Promise<UltrateamRecord | null> {
  const record = await teams.load(teamId);
  return record && typeof record === 'object' && record.teamId === teamId ? record : null;
}

export interface UltrateamIndexEntry {
  conversationId: string;
  /** The meeting that gets what the team made. */
  meetingId?: string;
  /** Member conversations that run on this machine, so opening one before its first turn finds its team at once. */
  memberChats?: string[];
  /** Has work left: it goes on by itself, or messages wait to reach its chat. */
  open: boolean;
  /** When it ended, or changed last. */
  changedAt: number;
}

function localMemberChatsOf(members: readonly UltrateamMemberRecord[]): string[] {
  const ids: string[] = [];
  for (const member of members) {
    if (member.outside) continue;
    if (!member.machineId) ids.push(member.childConversationId);
    for (const former of member.formerOccupants ?? []) {
      if (!former.machineId) ids.push(former.childConversationId);
    }
  }
  return ids;
}

/** Every saved team of the current workspace by its id, without reading its record again. */
export const ultrateamIndex = teams.index<UltrateamIndexEntry>((record) =>
  record && typeof record.teamId === 'string' && Array.isArray(record.members)
    ? {
      conversationId: record.conversationId,
      ...(record.sink?.kind === 'meeting' && { meetingId: record.sink.meetingId }),
      memberChats: localMemberChatsOf(record.members),
      open: !hasUltrateamEnded(record) || Boolean(record.outbox?.length),
      changedAt: record.finishedAt ?? record.updatedAt,
    }
    : undefined);

/** The saved teams of the current workspace, or only those `wanted` asks for; an unreadable one is skipped. */
export async function listUltrateams(wanted: (team: UltrateamIndexEntry) => boolean = () => true): Promise<UltrateamRecord[]> {
  const records: UltrateamRecord[] = [];
  for (const [teamId, team] of [...await ultrateamIndex.checked()]) {
    const record = wanted(team) && await loadUltrateam(teamId).catch(() => null);
    if (record) records.push(record);
  }
  return records;
}

export async function listChatUltrateams(conversationId: string): Promise<UltrateamRecord[]> {
  return (await listUltrateams((team) => team.conversationId === conversationId)).sort((a, b) => a.createdAt - b.createdAt);
}

export async function listMeetingUltrateams(meetingId: string): Promise<UltrateamRecord[]> {
  return (await listUltrateams((team) => team.meetingId === meetingId)).sort((a, b) => a.createdAt - b.createdAt);
}

const store = globalThis as typeof globalThis & { __flujoUltrateamChains?: Map<string, Promise<unknown>> };

/**
 * Change a team's record from its latest saved value, one change at a time per
 * team, so a member finishing a turn and the person pausing the team never
 * overwrite each other. A failed change does not block later ones.
 */
export async function mutateUltrateam(
  teamId: string,
  change: (record: UltrateamRecord) => UltrateamRecord | undefined,
  options: { keepUpdatedAt?: boolean } = {},
): Promise<UltrateamRecord | null> {
  store.__flujoUltrateamChains ??= new Map();
  return oneAfterTheOther(store.__flujoUltrateamChains, workspaceCacheKey('ultrateam', teamId), async () => {
    const current = await loadUltrateam(teamId);
    if (!current) return null;
    const next = change(current);
    if (!next) return current;
    const saved = options.keepUpdatedAt ? next : { ...next, updatedAt: Date.now() };
    await teams.save(teamId, saved);
    announceTeamChange(saved);
    return saved;
  });
}

/** The team's goal is the text of its whole job on the board, also after that changed. */
export async function keepUltrateamGoal(teamId: string, goal: string): Promise<void> {
  await mutateUltrateam(teamId, (current) => current.goal === goal ? undefined : { ...current, goal });
}

export async function createUltrateamRecord(record: UltrateamRecord): Promise<void> {
  await teams.save(record.teamId, record);
  announceTeamChange(record);
}

export async function deleteUltrateamRecord(teamId: string): Promise<void> {
  await teams.delete(teamId);
}

/** The list of chats shows how far the team is. */
export function tellChatOfTeam(record: UltrateamRecord): void {
  const { teamId, conversationId, status, tasks = { done: 0, total: 0 } } = record;
  noteTeamOfChat(conversationId, teamId, hasUltrateamEnded(record) ? undefined : { isPaused: status === 'paused', ...tasks });
}

/** The chat of the team shows it anew. */
function announceTeamChange(record: UltrateamRecord): void {
  tellChatOfTeam(record);
  void executionEventBus.announce(record.conversationId, { type: 'team:update', teamId: record.teamId });
}
