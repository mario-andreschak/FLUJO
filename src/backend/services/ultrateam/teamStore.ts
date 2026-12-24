import path from 'path';
import type { FleetSwarmSummary } from '@/shared/types/fleet';
import { deleteCollectionItem, loadCollectionItem, saveCollectionItem } from '@/utils/storage/backend';
import { collectionIndex } from '@/utils/storage/collectionIndex';
import { retryTransientFileOperation } from '@/utils/transientFileRetry';
import { getWorkspaceDataDir, workspaceCacheKey } from '@/utils/workspace';
import type { UltrateamMember, UltrateamProposal } from './teamSpec';

/**
 * Saved Ultrateams (#1706 step 5). The record says which chat a team belongs
 * to, who is in it and where it stands; the FACTORY board next to it holds the
 * work itself (tasks, reviews, messages, checklists). Both survive a restart:
 * on start-up every team that was working goes on.
 */

const COLLECTION = 'ultrateams';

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
  /** The instructions the current agent was last given; a change is passed on at its next turn. */
  instructionsSeen?: string;
  usage?: { inputTokens: number; outputTokens: number };
  lastError?: string;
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
}

export interface UltrateamRecord {
  teamId: string;
  conversationId: string;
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
  result?: string;
  error?: string;
  /** Why the team is paused: by the person, or because the chat was stopped. */
  pausedBy?: 'person' | 'chat-stopped';
  /** Messages to the chat that could not be delivered yet; the sweep tries again. */
  outbox?: TeamChatMessage[];
  /** The linked machine whose call started the team (#1894): its members' turns never get this machine's fleet tools. */
  startedByMachine?: string;
  /** What the Fleet map shows of an ended team, so its board is never opened for that again. */
  fleetSummary?: UltrateamFleetSummary;
}

export const hasUltrateamEnded = (record: Pick<UltrateamRecord, 'status'>): boolean => !['working', 'paused'].includes(record.status);

export const ULTRATEAM_GOAL_TASK = 'goal';

/** The folder of one team: its FACTORY board and its members' work folders. */
export function ultrateamDirectory(teamId: string): string {
  return path.join(getWorkspaceDataDir(), 'ultrateam', teamId);
}

export function ultrateamBoardPath(teamId: string): string {
  return path.join(ultrateamDirectory(teamId), 'board.sqlite');
}

export async function loadUltrateam(teamId: string): Promise<UltrateamRecord | null> {
  const record = await retryTransientFileOperation(
    () => loadCollectionItem<UltrateamRecord | null>(COLLECTION, teamId, null),
    { label: 'ultrateam-read' },
  );
  return record && typeof record === 'object' && record.teamId === teamId ? record : null;
}

export interface UltrateamIndexEntry {
  conversationId: string;
  /** Has work left: it goes on by itself, or messages wait to reach its chat. */
  open: boolean;
  /** When it ended, or changed last. */
  changedAt: number;
}

/** Every saved team of the current workspace by its id, without reading its record again. */
export const ultrateamIndex = collectionIndex<UltrateamRecord, UltrateamIndexEntry>(COLLECTION, (record) =>
  record && typeof record.teamId === 'string' && Array.isArray(record.members)
    ? { conversationId: record.conversationId, open: !hasUltrateamEnded(record) || Boolean(record.outbox?.length), changedAt: record.finishedAt ?? record.updatedAt }
    : undefined);

/** The saved teams of the current workspace, or only those `wanted` asks for; an unreadable one is skipped. */
export async function listUltrateams(wanted: (team: UltrateamIndexEntry) => boolean = () => true): Promise<UltrateamRecord[]> {
  const ids = [...await ultrateamIndex()].filter(([, team]) => wanted(team)).map(([teamId]) => teamId);
  const records = await Promise.all(ids.map((teamId) => loadUltrateam(teamId).catch(() => null)));
  return records.filter((record) => record !== null);
}

export async function listChatUltrateams(conversationId: string): Promise<UltrateamRecord[]> {
  return (await listUltrateams((team) => team.conversationId === conversationId)).sort((a, b) => a.createdAt - b.createdAt);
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
  const chains = store.__flujoUltrateamChains;
  const key = workspaceCacheKey('ultrateam', teamId);
  const previous = chains.get(key) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(async () => {
    const current = await loadUltrateam(teamId);
    if (!current) return null;
    const next = change(current);
    if (!next) return current;
    const saved = options.keepUpdatedAt ? next : { ...next, updatedAt: Date.now() };
    await retryTransientFileOperation(() => saveCollectionItem(COLLECTION, teamId, saved), { label: 'ultrateam-save' });
    return saved;
  });
  chains.set(key, run);
  try {
    return await run;
  } finally {
    if (chains.get(key) === run) chains.delete(key);
  }
}

export async function createUltrateamRecord(record: UltrateamRecord): Promise<void> {
  await retryTransientFileOperation(() => saveCollectionItem(COLLECTION, record.teamId, record), { label: 'ultrateam-save' });
}

export async function deleteUltrateamRecord(teamId: string): Promise<void> {
  await retryTransientFileOperation(() => deleteCollectionItem(COLLECTION, teamId), { label: 'ultrateam-delete' });
}

export function proposalOf(record: UltrateamRecord): UltrateamProposal {
  return { goal: record.goal, members: record.members, ...(record.checklist ? { checklist: record.checklist } : {}) };
}
