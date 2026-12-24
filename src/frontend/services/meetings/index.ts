"use client";

import type {
  CreateMeetingInput,
  CreateMeetingParticipantInput,
  MeetingEvent,
  MeetingRecord,
  MeetingSummary,
} from '@/shared/types/meeting';
import type { UltrateamStartRequest, UltrateamView } from '@/shared/types/ultrateam';
import { OWNER_ACTION_HEADERS } from '@/frontend/utils/ownerAction';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { createLogger } from '@/utils/logger';

const log = createLogger('frontend/services/meetings');
const BASE = '/v1/meetings';

export interface MeetingDetailResponse {
  meeting: MeetingRecord;
  events: MeetingEvent[];
}

export interface MeetingStreamHandlers {
  onEvent: (event: MeetingEvent) => void;
  onOpen?: () => void;
  onError?: (event: Event) => void;
}

export class MeetingRequestError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
    this.name = 'MeetingRequestError';
  }
}

async function parse<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const message = data && typeof data === 'object' && 'error' in data
      ? String(data.error)
      : `Meeting request failed (HTTP ${response.status})`;
    throw new MeetingRequestError(message, typeof data?.code === 'string' ? data.code : undefined);
  }
  return data as T;
}

class MeetingsService {
  async list(): Promise<MeetingSummary[]> {
    return parse<MeetingSummary[]>(await fetch(withWorkspaceUrl(BASE)));
  }

  async listForConversation(conversationId: string): Promise<MeetingSummary[]> {
    return parse<MeetingSummary[]>(
      await fetch(
        withWorkspaceUrl(`${BASE}?originConversationId=${encodeURIComponent(conversationId)}`),
        { cache: 'no-store' },
      ),
    );
  }

  async startConsult(input: {
    conversationId: string;
    ask?: string;
    /** Left out, FLUJO asks the best AI beside the one that answers in the chat. */
    participants?: CreateMeetingParticipantInput[];
  }): Promise<MeetingRecord> {
    const result = await parse<{ meeting: MeetingRecord }>(
      await fetch(withWorkspaceUrl(`${BASE}/consult`), {
        method: 'POST',
        headers: OWNER_ACTION_HEADERS,
        body: JSON.stringify(input),
      }),
    );
    return result.meeting;
  }

  /** Takes the line of a finished second opinion out of its chat; the answers stay. */
  async putAway(id: string): Promise<void> {
    await parse(await fetch(withWorkspaceUrl(`${BASE}/${encodeURIComponent(id)}`), {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ putAway: true }),
    }));
  }

  async addParticipant(id: string, participant: CreateMeetingParticipantInput): Promise<MeetingRecord> {
    const result = await parse<{ meeting: MeetingRecord }>(
      await fetch(withWorkspaceUrl(`${BASE}/${encodeURIComponent(id)}/participants`), {
        method: 'POST',
        headers: OWNER_ACTION_HEADERS,
        body: JSON.stringify(participant),
      }),
    );
    return result.meeting;
  }

  async promoteToMeeting(
    id: string,
    options: { maxRounds?: number; includeHost?: boolean; direction?: string; autoResume?: boolean } = {},
  ): Promise<MeetingRecord> {
    const result = await parse<{ meeting: MeetingRecord }>(
      await fetch(withWorkspaceUrl(`${BASE}/${encodeURIComponent(id)}/promote`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(options),
      }),
    );
    return result.meeting;
  }

  async listTeams(id: string): Promise<UltrateamView[]> {
    const result = await parse<{ teams: UltrateamView[] }>(
      await fetch(withWorkspaceUrl(`${BASE}/${encodeURIComponent(id)}/teams`), { cache: 'no-store' }),
    );
    return Array.isArray(result.teams) ? result.teams : [];
  }

  async commissionTeam(
    id: string,
    team: UltrateamStartRequest,
  ): Promise<{ teamId: string; meeting: MeetingRecord }> {
    return parse<{ teamId: string; meeting: MeetingRecord }>(
      await fetch(withWorkspaceUrl(`${BASE}/${encodeURIComponent(id)}/teams`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(team),
      }),
    );
  }

  async create(input: CreateMeetingInput): Promise<MeetingRecord> {
    return parse<MeetingRecord>(await fetch(withWorkspaceUrl(BASE), {
      method: 'POST',
      headers: OWNER_ACTION_HEADERS,
      body: JSON.stringify(input),
    }));
  }

  async get(id: string): Promise<MeetingDetailResponse> {
    return parse<MeetingDetailResponse>(await fetch(withWorkspaceUrl(`${BASE}/${encodeURIComponent(id)}`)));
  }

  async start(id: string): Promise<MeetingRecord> {
    const result = await parse<{ meeting: MeetingRecord }>(await fetch(
      withWorkspaceUrl(`${BASE}/${encodeURIComponent(id)}/start`),
      { method: 'POST' },
    ));
    return result.meeting;
  }

  async resume(id: string, direction?: string): Promise<MeetingRecord> {
    const result = await parse<{ meeting: MeetingRecord }>(await fetch(
      withWorkspaceUrl(`${BASE}/${encodeURIComponent(id)}/resume`),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ direction }),
      },
    ));
    return result.meeting;
  }

  async cancel(id: string): Promise<MeetingRecord> {
    const result = await parse<{ meeting: MeetingRecord }>(await fetch(
      withWorkspaceUrl(`${BASE}/${encodeURIComponent(id)}/cancel`),
      { method: 'POST' },
    ));
    return result.meeting;
  }

  async addPrivateNote(id: string, content: string): Promise<MeetingEvent> {
    const result = await parse<{ event: MeetingEvent }>(await fetch(
      withWorkspaceUrl(`${BASE}/${encodeURIComponent(id)}/private-notes`),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content }),
      },
    ));
    return result.event;
  }

  async steer(id: string, content: string): Promise<MeetingEvent> {
    const result = await parse<{ event: MeetingEvent }>(await fetch(
      withWorkspaceUrl(`${BASE}/${encodeURIComponent(id)}/interventions`),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content }),
      },
    ));
    return result.event;
  }

  subscribe(
    id: string,
    handlers: MeetingStreamHandlers,
    fromSeq?: number,
  ): EventSource {
    const suffix = fromSeq === undefined ? '' : `?fromSeq=${encodeURIComponent(fromSeq)}`;
    const source = new EventSource(withWorkspaceUrl(
      `${BASE}/${encodeURIComponent(id)}/events${suffix}`,
    ));

    source.onopen = () => handlers.onOpen?.();
    source.onmessage = (message) => {
      try {
        handlers.onEvent(JSON.parse(message.data) as MeetingEvent);
      } catch (error) {
        log.warn('Could not parse meeting event', { id, error });
      }
    };
    source.onerror = (event) => handlers.onError?.(event);
    return source;
  }
}

export const meetingsService = new MeetingsService();
