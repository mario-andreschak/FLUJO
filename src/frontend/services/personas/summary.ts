"use client";

import type { PersonaActivity } from '@/shared/types/enduringAgent';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { answerOf } from '@/frontend/utils/request';


const SUMMARY_PATH = '/v1/personas/summary';

export type PersonaHumanStatus =
  | 'working'
  | 'waiting-for-you'
  | 'paused'
  | 'up-next'
  | 'needs-attention';

export interface PersonaSummary {
  id: string;
  name: string;
  role?: { id: string; name: string; version: number };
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
}

export interface ListPersonaSummariesOptions {
  cursor?: string | null;
  pageSize?: number;
  signal?: AbortSignal;
}

export function listPersonaSummaries({
  cursor,
  pageSize,
  signal,
}: ListPersonaSummariesOptions = {}): Promise<PersonaSummaryPage> {
  const params = new URLSearchParams();
  if (cursor) params.set('cursor', cursor);
  if (pageSize !== undefined) params.set('pageSize', String(pageSize));
  const query = params.toString();
  return fetch(withWorkspaceUrl(
    query ? `${SUMMARY_PATH}?${query}` : SUMMARY_PATH,
  ), { signal }).then((response) => answerOf<PersonaSummaryPage>(response));
}
