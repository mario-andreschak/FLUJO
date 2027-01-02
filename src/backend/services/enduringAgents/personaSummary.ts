import type {
  Persona,
  PersonaActivity,
  RoleVersion,
} from '@/shared/types/enduringAgent';
import { openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { asksPerson } from '@/shared/types/chatPage';

import { activityIdForMailbox } from './ids';
import type { BasePersonaIndexEntry, PersonaActivityIndexEntry } from './indexing';
import {
  getPersonaMailboxItem,
  getRoleVersion,
  listPersonaPage,
  listPersonaSummaryRecords,
} from './store';

export const DEFAULT_PERSONA_SUMMARY_PAGE_SIZE = 24;
export const MAX_PERSONA_SUMMARY_PAGE_SIZE = 100;

export type PersonaHumanStatus =
  | 'working'
  | 'waiting-for-you'
  | 'paused'
  | 'up-next'
  | 'needs-attention';

export interface PersonaSummary {
  id: string;
  name: string;
  /** Missing when its template is lost. */
  role?: Pick<RoleVersion, 'id' | 'name' | 'version'>;
  presentation?: { avatarUrl?: string };
  mission?: string;
  favorite?: boolean;
  folder?: string;
  status: PersonaHumanStatus;
  currentWork: null | {
    activityId: string;
    kind: PersonaActivity['kind'];
    status: PersonaActivity['status'];
    summary?: string;
  };
  queuedCount: number;
  setupCounts: {
    behaviors: number;
    apps: number;
    memories: number;
  };
  capabilities: {
    talk: boolean;
    open: boolean;
    assign: boolean;
  };
  updatedAt: number;
}

export interface PersonaSummaryPage {
  items: PersonaSummary[];
  nextCursor: string | null;
  hasMore: boolean;
  /** All there are, on every page. */
  total: number;
}

export interface ListPersonaSummariesOptions {
  cursor?: string | null;
  pageSize?: number;
}

export class InvalidPersonaSummaryCursorError extends Error {
  constructor() {
    super('Invalid Persona summary cursor.');
    this.name = 'InvalidPersonaSummaryCursorError';
  }
}

function encodeCursor(personaId: string): string {
  return Buffer.from(JSON.stringify({ after: personaId }), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): string {
  try {
    const value = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    ) as { after?: unknown };
    if (typeof value.after !== 'string' || value.after.length === 0) {
      throw new InvalidPersonaSummaryCursorError();
    }
    return value.after;
  } catch (error) {
    if (error instanceof InvalidPersonaSummaryCursorError) throw error;
    throw new InvalidPersonaSummaryCursorError();
  }
}

function boundedPageSize(value: number | undefined): number {
  if (value === undefined) return DEFAULT_PERSONA_SUMMARY_PAGE_SIZE;
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError('pageSize must be a positive integer.');
  }
  return Math.min(value, MAX_PERSONA_SUMMARY_PAGE_SIZE);
}

const CURRENT_STATUSES: readonly PersonaActivity['status'][] = ['running', 'waiting', 'error', 'queued'];

function latestActivity(entries: readonly PersonaActivityIndexEntry[]): PersonaActivityIndexEntry | undefined {
  const rank = (activity: PersonaActivityIndexEntry) => CURRENT_STATUSES.indexOf(activity.status);
  return entries
    .filter((activity) => rank(activity) >= 0)
    .sort((left, right) => (
      rank(left) - rank(right)
      || right.updatedAt - left.updatedAt
      || left.id.localeCompare(right.id)
    ))[0];
}

/** Its chat waits for an answer while its run is still there. */
async function waitsForAnswer({ status, conversationId }: PersonaActivityIndexEntry): Promise<boolean> {
  if (status !== 'running' || !conversationId) return false;
  const chat = (await openConversationIndex(conversationId)).get(conversationId);
  return chat !== undefined && asksPerson(chat);
}

/** What the current Activity is about, as its mailbox item says. The two were last saved close together. */
async function summaryOf(activity: PersonaActivityIndexEntry, personaId: string, mail: readonly BasePersonaIndexEntry[]): Promise<string | undefined> {
  const distance = (entry: BasePersonaIndexEntry) => Math.abs(entry.updatedAt - activity.updatedAt);
  const source = mail
    .filter((entry) => entry.status !== 'queued')
    .sort((left, right) => distance(left) - distance(right))
    .find((entry) => activityIdForMailbox(entry.id) === activity.id);
  return source ? (await getPersonaMailboxItem(personaId, source.id))?.summary : undefined;
}

function humanStatus(
  persona: Persona,
  activity: PersonaActivityIndexEntry | undefined,
  asks: boolean | undefined,
  hasQueuedWork: boolean,
): PersonaHumanStatus {
  if (persona.lifecycleState === 'disabled' || persona.lifecycleState === 'error') {
    return 'needs-attention';
  }
  if (persona.lifecycleState === 'sleeping') return 'paused';
  if (asks) return 'waiting-for-you';
  if (activity?.status === 'running' || persona.lifecycleState === 'busy') {
    return 'working';
  }
  if (activity?.status === 'waiting' || persona.lifecycleState === 'waiting') {
    return 'waiting-for-you';
  }
  if (activity?.status === 'error') return 'needs-attention';
  if (hasQueuedWork) return 'up-next';
  return 'up-next';
}

export async function listPersonaSummaries(
  options: ListPersonaSummariesOptions = {},
): Promise<PersonaSummaryPage> {
  const pageSize = boundedPageSize(options.pageSize);
  const after = options.cursor ? decodeCursor(options.cursor) : null;
  const { personas: page, next, total } = await listPersonaPage(after, pageSize);
  const roleIds = [...new Set(page.map((persona) => persona.roleVersionId))];
  const [recordsByPersona, roles] = await Promise.all([
    listPersonaSummaryRecords(page.map(({ id }) => id)),
    Promise.all(roleIds.map(getRoleVersion)),
  ]);
  const rolesById = new Map(roleIds.map((id, index) => [id, roles[index]]));

  const items = await Promise.all(page.map(async (persona): Promise<PersonaSummary> => {
    const role = rolesById.get(persona.roleVersionId);
    const records = recordsByPersona.get(persona.id)!;
    const current = latestActivity(records.activities);
    const queuedCount = records.mailboxItems.filter((record) => record.status === 'queued').length;
    const openWorkCount = records.workItems.filter((record) => (
      record.status !== 'completed' && record.status !== 'cancelled'
    )).length;
    const currentSummary = current && await summaryOf(current, persona.id, records.mailboxItems);

    return {
      id: persona.id,
      name: persona.name,
      ...(role ? { role: { id: role.id, name: role.name, version: role.version } } : {}),
      ...(persona.presentation?.avatarUrl
        ? { presentation: { avatarUrl: persona.presentation.avatarUrl } }
        : {}),
      ...(persona.mission ? { mission: persona.mission } : {}),
      ...(persona.favorite ? { favorite: true } : {}),
      ...(persona.folder ? { folder: persona.folder } : {}),
      status: humanStatus(persona, current, current && await waitsForAnswer(current), queuedCount > 0 || openWorkCount > 0),
      currentWork: current
        ? {
          activityId: current.id,
          kind: current.kind,
          status: current.status,
          ...(currentSummary ? { summary: currentSummary } : {}),
        }
        : null,
      queuedCount,
      setupCounts: {
        behaviors: records.behaviorBindings.length,
        apps: records.appGrants.length,
        memories: records.memoryItems.filter((record) => record.status !== 'forgotten').length,
      },
      capabilities: {
        talk: true,
        open: true,
        assign: true,
      },
      updatedAt: records.mailboxItems.reduce(
        (latest, record) => Math.max(latest, record.updatedAt),
        Math.max(persona.updatedAt, current?.updatedAt ?? 0),
      ),
    };
  }));

  return { items, hasMore: next !== null, nextCursor: next === null ? null : encodeCursor(next), total };
}
