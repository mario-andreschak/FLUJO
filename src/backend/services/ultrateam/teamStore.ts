import path from 'path';
import { deleteCollectionItem, listCollectionItems, loadCollectionItem, saveCollectionItem } from '@/utils/storage/backend';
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

export interface UltrateamMemberRecord extends UltrateamMember {
  /** The member's own child conversation, the same for every turn it takes. */
  childConversationId: string;
  stopped?: boolean;
  turns?: number;
  usage?: { inputTokens: number; outputTokens: number };
  lastError?: string;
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
}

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

/** Every saved team of the current workspace; an unreadable file is skipped. */
export async function listUltrateams(): Promise<UltrateamRecord[]> {
  const records = await listCollectionItems<UltrateamRecord>(COLLECTION);
  return records.filter((record) => record && typeof record === 'object' && typeof record.teamId === 'string' && Array.isArray(record.members));
}

export async function listChatUltrateams(conversationId: string): Promise<UltrateamRecord[]> {
  return (await listUltrateams()).filter((record) => record.conversationId === conversationId).sort((a, b) => a.createdAt - b.createdAt);
}

const store = globalThis as typeof globalThis & { __flujoUltrateamChains?: Map<string, Promise<unknown>> };

/**
 * Change a team's record from its latest saved value, one change at a time per
 * team, so a member finishing a turn and the person pausing the team never
 * overwrite each other. A failed change does not block later ones.
 */
export async function mutateUltrateam(teamId: string, change: (record: UltrateamRecord) => UltrateamRecord | undefined): Promise<UltrateamRecord | null> {
  store.__flujoUltrateamChains ??= new Map();
  const chains = store.__flujoUltrateamChains;
  const key = workspaceCacheKey('ultrateam', teamId);
  const previous = chains.get(key) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(async () => {
    const current = await loadUltrateam(teamId);
    if (!current) return null;
    const next = change(current);
    if (!next) return current;
    const saved = { ...next, updatedAt: Date.now() };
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
