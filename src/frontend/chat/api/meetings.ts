import type { MeetingMotionKind, MeetingNote, MeetingRecord } from '@/shared/types/meeting';
import type { UltrateamStartRequest, UltrateamView } from '@/shared/types/ultrateam';
import type { Ask } from './ask';

/** What a person can put to the vote. */
export type PersonsMotion = Exclude<MeetingMotionKind, 'commission-team'>;

export type MeetingWish =
  | { motion: { kind: PersonsMotion; proposal?: string } }
  /** Some of them talk among themselves after this round. */
  | { group: { participantIds: string[]; topic: string; maxRounds?: number } };

/** What a chat that is a meeting has besides its talk. */
export interface MeetingsApi {
  meeting(chatId: string): Promise<MeetingRecord>;
  /** A meeting that has ended, waits or was stopped goes on, for as many rounds. */
  goOnWithMeeting(chatId: string, rounds?: number): Promise<void>;
  askMeeting(chatId: string, wish: MeetingWish): Promise<void>;
  notesOfMeeting(chatId: string): Promise<MeetingNote[]>;
  noteInMeeting(chatId: string, content: string): Promise<void>;
  teamsOfMeeting(chatId: string): Promise<UltrateamView[]>;
  /** The meeting waits for nothing: what the team found out is said in it when it is there. */
  startTeamInMeeting(chatId: string, goal: string): Promise<void>;
}

/** The smallest team that can finish a job: one who plans, one who builds and one who checks. */
const members: UltrateamStartRequest['members'] = [
  { name: 'planner', role: 'lead' }, { name: 'builder', role: 'builder' }, { name: 'reviewer', role: 'reviewer' },
];

export const meetingPath = (id: string) => `/v1/meetings/${encodeURIComponent(id)}`;

export function createMeetingsApi(ask: Ask): MeetingsApi {
  return {
    meeting: async id => (await ask<{ meeting: MeetingRecord }>(`${meetingPath(id)}?events=none`)).meeting,
    goOnWithMeeting: async (id, maxRounds) => { await ask(`${meetingPath(id)}/resume`, 'POST', { maxRounds }); },
    askMeeting: async (id, wish) => { await ask(`${meetingPath(id)}/interventions`, 'POST', wish); },
    notesOfMeeting: async id => (await ask<{ notes: MeetingNote[] }>(`${meetingPath(id)}/private-notes`)).notes,
    noteInMeeting: async (id, content) => { await ask(`${meetingPath(id)}/private-notes`, 'POST', { content }); },
    teamsOfMeeting: async id => (await ask<{ teams: UltrateamView[] }>(`${meetingPath(id)}/teams`)).teams,
    startTeamInMeeting: async (id, goal) => {
      await ask(`${meetingPath(id)}/teams`, 'POST', { goal, members } satisfies UltrateamStartRequest);
    },
  };
}
