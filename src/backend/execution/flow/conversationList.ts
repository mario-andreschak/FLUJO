import type {
  ConversationHelperNode,
  ConversationHelpersResponse,
  ConversationListQuery,
  ConversationListResponse,
  ConversationListRow,
  ConversationMarks,
  ConversationSummary,
} from '@/shared/types/conversationSummary';

function working(summary: ConversationSummary): boolean {
  return summary.status === 'running'
    || summary.status === 'awaiting_tool_approval'
    || summary.status === 'paused_debug';
}

function waiting(summary: ConversationSummary): boolean {
  return summary.waitingFor !== undefined;
}

function helperRoot(
  summary: ConversationSummary,
  byId: Map<string, ConversationSummary>,
): string | undefined {
  if (!summary.parentConversationId) return undefined;
  if (summary.rootConversationId && byId.has(summary.rootConversationId)) {
    return summary.rootConversationId;
  }
  let current: ConversationSummary | undefined = summary;
  const seen = new Set<string>();
  while (current?.parentConversationId && !seen.has(current.id)) {
    seen.add(current.id);
    const parent = byId.get(current.parentConversationId);
    if (!parent) return current.parentConversationId;
    current = parent;
  }
  return current?.id;
}

function projectedRoots(summaries: ConversationSummary[]): ConversationSummary[] {
  const byId = new Map(summaries.map(summary => [summary.id, summary]));
  const descendants = new Map<string, ConversationSummary[]>();
  for (const summary of summaries) {
    const root = helperRoot(summary, byId);
    if (!root) continue;
    const list = descendants.get(root) ?? [];
    list.push(summary);
    descendants.set(root, list);
  }
  return summaries
    .filter(summary => !summary.parentConversationId)
    .map(summary => {
      const helpers = descendants.get(summary.id) ?? [];
      if (helpers.length === 0) return summary;
      const waitingHelpers = helpers
        .filter(waiting)
        .sort((left, right) => (left.waitingSince ?? left.updatedAt) - (right.waitingSince ?? right.updatedAt));
      const lifted = waitingHelpers[0];
      return {
        ...summary,
        helpers: {
          total: helpers.length,
          working: helpers.filter(item => working(item) && !waiting(item)).length,
          waiting: waitingHelpers.length,
        },
        ...(lifted && !summary.waitingFor
          ? {
              waitingFor: lifted.waitingFor,
              waitingSince: lifted.waitingSince,
              waitingText: lifted.waitingText,
            }
          : {}),
      };
    });
}

function matchesQuery(summary: ConversationSummary, query: ConversationListQuery): boolean {
  if (query.state?.length && (!summary.status || !query.state.includes(summary.status))) return false;
  if (query.agent && summary.agentName !== query.agent) return false;
  if (query.ai && summary.ai !== query.ai) return false;
  if (query.machine && summary.machine !== query.machine) return false;
  if (query.from !== undefined && summary.updatedAt < query.from) return false;
  if (query.to !== undefined && summary.updatedAt > query.to) return false;
  if (query.folder) {
    const value = [summary.folder?.project, summary.folder?.path, summary.folder?.branch]
      .filter(Boolean)
      .join(' ')
      .toLocaleLowerCase();
    if (!value.includes(query.folder.toLocaleLowerCase())) return false;
  }
  if (query.q && !summary.title.toLocaleLowerCase().includes(query.q.toLocaleLowerCase())) return false;
  return true;
}

function asRow(summary: ConversationSummary, marks: ConversationMarks): ConversationListRow {
  const changedAt = Math.max(summary.finishedAt ?? 0, summary.waitingSince ?? 0);
  return {
    ...summary,
    marks,
    unread: changedAt > (marks.seenAt ?? 0),
  };
}

function pinnedThenNewest(left: ConversationListRow, right: ConversationListRow): number {
  if (Boolean(left.marks.pinned) !== Boolean(right.marks.pinned)) {
    return left.marks.pinned ? -1 : 1;
  }
  return right.updatedAt - left.updatedAt || left.id.localeCompare(right.id);
}

function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ offset }), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string | undefined): number {
  if (!cursor) return 0;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { offset?: unknown };
    return Number.isSafeInteger(parsed.offset) && Number(parsed.offset) >= 0 ? Number(parsed.offset) : 0;
  } catch {
    return 0;
  }
}

export function expandConversationIdsWithHelpers(
  ids: Iterable<string>,
  summaries: ConversationSummary[],
): string[] {
  const selected = new Set(ids);
  const children = new Map<string, string[]>();
  for (const summary of summaries) {
    if (!summary.parentConversationId) continue;
    const siblings = children.get(summary.parentConversationId) ?? [];
    siblings.push(summary.id);
    children.set(summary.parentConversationId, siblings);
  }
  const queue = [...selected];
  for (let index = 0; index < queue.length; index += 1) {
    for (const child of children.get(queue[index]) ?? []) {
      if (selected.has(child)) continue;
      selected.add(child);
      queue.push(child);
    }
  }
  return [...selected];
}

export function buildConversationList(
  summaries: ConversationSummary[],
  marksById: Record<string, ConversationMarks>,
  query: ConversationListQuery,
  version = 0,
  now = Date.now(),
): ConversationListResponse {
  const view = query.view ?? 'active';
  const rows = projectedRoots(summaries)
    .filter(summary => {
      const marks = marksById[summary.id] ?? {};
      if (view === 'archived') return marks.archivedAt !== undefined;
      if (view === 'active') {
        if (marks.archivedAt !== undefined) return false;
        if (marks.snoozedUntil !== undefined && marks.snoozedUntil > now) return false;
      }
      return true;
    })
    .filter(summary => matchesQuery(summary, query))
    .map(summary => asRow(summary, marksById[summary.id] ?? {}));

  const needsYou = rows
    .filter(row => waiting(row))
    .sort((left, right) =>
      (left.waitingSince ?? left.updatedAt) - (right.waitingSince ?? right.updatedAt)
      || left.id.localeCompare(right.id));
  const workingRows = rows.filter(row => !waiting(row) && working(row)).sort(pinnedThenNewest);
  const remaining = rows.filter(row => !waiting(row) && !working(row)).sort(pinnedThenNewest);
  const ordered = [...needsYou, ...workingRows, ...remaining];
  const offset = decodeCursor(query.cursor);
  const limit = query.limit === undefined ? ordered.length : Math.max(0, query.limit);
  const page = ordered.slice(offset, offset + limit);
  const pageIds = new Set(page.map(row => row.id));
  const nextOffset = offset + page.length;

  return {
    groups: {
      needsYou: needsYou.filter(row => pageIds.has(row.id)),
      working: workingRows.filter(row => pageIds.has(row.id)),
    },
    rows: remaining.filter(row => pageIds.has(row.id)),
    ...(nextOffset < ordered.length ? { nextCursor: encodeCursor(nextOffset) } : {}),
    total: ordered.length,
    version,
  };
}

function helperNode(
  summary: ConversationSummary,
  children: Map<string, ConversationSummary[]>,
): ConversationHelperNode {
  return {
    ...summary,
    children: (children.get(summary.id) ?? [])
      .sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id))
      .map(child => helperNode(child, children)),
  };
}

export function buildConversationHelpers(
  id: string,
  summaries: ConversationSummary[],
): ConversationHelpersResponse {
  const children = new Map<string, ConversationSummary[]>();
  for (const summary of summaries) {
    if (!summary.parentConversationId) continue;
    const list = children.get(summary.parentConversationId) ?? [];
    list.push(summary);
    children.set(summary.parentConversationId, list);
  }
  return {
    id,
    children: (children.get(id) ?? []).map(child => helperNode(child, children)),
  };
}
