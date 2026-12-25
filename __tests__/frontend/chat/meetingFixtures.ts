import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { MeetingNews, MeetingParticipant, MeetingRecord } from '@/shared/types/meeting';

export const idOf = (name: string) => name.toLowerCase();

export const meetingSetup = (names: string[], more: Partial<ChatSetup> = {}): ChatSetup => ({
  answerer: { kind: 'meeting', id: 'meeting', name: '' },
  apps: [],
  level: 'matters',
  meeting: { participants: names.map(name => ({ id: idOf(name), name, flowId: `agent-${idOf(name)}` })), policy: { maxRounds: 2 } },
  ...more,
});

export const memberNamed = (name: string, more: Partial<MeetingParticipant> = {}): MeetingParticipant => ({
  id: idOf(name), name, flowId: `agent-${idOf(name)}`, conversationId: `chat-of-${idOf(name)}`, role: 'participant', status: 'idle', joinedAt: 1, ...more,
}) as MeetingParticipant;

export const meetingNamed = (id: string, participants: MeetingParticipant[], more: Partial<MeetingRecord> = {}): MeetingRecord => ({
  version: 1, id, title: 'Launch', openingPrompt: 'When do we launch?', status: 'completed', phase: 'completed', participants,
  policy: { maxRounds: 2, concurrencyLimit: 4, moderatorMode: 'none' }, roundNumber: 1, motions: [], lastEventSeq: 3, createdAt: 1, updatedAt: 2, startedAt: 1, completedAt: 2, ...more,
}) as MeetingRecord;

/** What somebody said in the meeting, as its chat holds it. */
export const voiceOf = (name: string, id: string, content: string): FlujoChatMessage => ({
  id, role: 'user', content, timestamp: Number(/\d+/.exec(id)?.[0] ?? 0) * 1000,
  agentMessage: { kind: 'voice', senderName: name, senderConversationId: `chat-of-${idOf(name)}` },
}) as FlujoChatMessage;

export const newsLine = (id: string, news: Record<string, unknown>): FlujoChatMessage => ({
  id, role: 'user', content: '', injected: true, timestamp: Number(/\d+/.exec(id)?.[0] ?? 0) * 1000,
  meetingEvent: { version: 1, meetingId: 'chat', eventId: id, seq: 1, timestamp: 1, audience: 'public', ...news } as unknown as MeetingNews,
}) as FlujoChatMessage;
