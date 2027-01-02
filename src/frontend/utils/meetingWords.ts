import type { I18nContextValue } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import type { MeetingErrorCode, MeetingMotion, MeetingNews, MeetingRecord, MeetingRestCode } from '@/shared/types/meeting';

type Words = Pick<I18nContextValue, 't' | 'formatList' | 'formatNumber'>;

interface SaidNews {
  says: string;
  /** What does not fit into the line. */
  more?: string;
}

const why: Record<MeetingRestCode, TranslationKey> = {
  rests: 'chat.meeting.news.waits',
  'answer-cut-off': 'chat.meeting.why.answerCutOff',
  'round-cut-off': 'chat.meeting.why.roundCutOff',
  'waiting-for-guests': 'chat.meeting.why.waitingForGuests',
  gone: 'chat.meeting.why.gone',
  'switched-off': 'chat.meeting.why.switchedOff',
  'one-failed': 'chat.meeting.why.oneFailed',
  'all-failed': 'chat.meeting.why.allFailed',
};

/** Why something did not work, in the words of the reader where FLUJO knows what happened. */
export const sayWhy = ({ error, errorCode }: { error?: string; errorCode?: MeetingErrorCode }, t: Words['t']): string | undefined =>
  errorCode ? t(why[errorCode]) : error;

/** Why the chat of a meeting stands still, when FLUJO itself knows it. */
export const sayRest = (code: string | undefined, t: Words['t']): string | undefined =>
  code !== undefined && Object.hasOwn(why, code) ? t(why[code as MeetingRestCode]) : undefined;

/** Why a meeting does not go on, with the name of the one it waits for. */
export function sayWhyItRests({ waitsFor, participants, ...meeting }: MeetingRecord, t: Words['t']): string | undefined {
  const name = participants.find(({ id }) => id === waitsFor)?.name;
  return name && meeting.errorCode === 'waiting-for-guests' ? t('chat.meeting.why.waitsFor', { name }) : sayWhy(meeting, t);
}

const withReason = (words: string, reason: string | undefined) => reason ? `${words}: ${reason}` : words;

export const sayMotion = ({ kind }: Pick<MeetingMotion, 'kind'>, t: Words['t']): string => t(`chat.meeting.motion.${kind}`);

export function sayResult(
  { outcome, tally }: { outcome: Exclude<MeetingMotion['status'], 'open'>; tally: { yes: number; no: number; abstain: number } },
  { t, formatNumber }: Words,
): string {
  if (outcome === 'cancelled') return t('chat.meeting.motion.cancelled');
  const votes = { yes: formatNumber(tally.yes), no: formatNumber(tally.no), abstain: formatNumber(tally.abstain) };
  return t(outcome === 'accepted' ? 'chat.meeting.motion.accepted' : 'chat.meeting.motion.rejected', votes);
}

/** What happened in a meeting, in the language of the reader. Nothing when the reader needs no word about it. */
export function sayNews(news: MeetingNews, words: Words): SaidNews | undefined {
  const { t, formatList, formatNumber } = words;
  const nameOf = (id: string) => news.names?.[id] || t('chat.meeting.somebody');
  const namesOf = (ids: readonly string[]) => formatList(ids.map(nameOf));
  switch (news.type) {
    case 'round:started':
      return { says: t('chat.meeting.news.round', { round: formatNumber(news.round.talked ?? news.round.number) }) };
    case 'participant:joined':
      return { says: t('chat.meeting.news.joined', { name: news.participantName }) };
    case 'participant:left':
      return { says: withReason(t('chat.meeting.news.left', { name: news.participantName }), news.reason) };
    case 'participant:silent':
      return { says: withReason(t('chat.meeting.news.silent', { name: news.participantName }), news.reason) };
    case 'participant:error':
      return { says: withReason(t('chat.meeting.news.noAnswer', { name: news.participantName }), sayWhy(news, t)) };
    case 'private-message':
      return {
        says: t('chat.meeting.news.private', { from: news.fromTeamId ? t('chat.meeting.aTeam') : nameOf(news.fromParticipantId), to: namesOf(news.toParticipantIds) }),
        more: news.content,
      };
    case 'private-note':
      return { says: withReason(t('chat.meeting.news.note'), news.content) };
    case 'motion:opened': {
      const { proposal, reason } = news.motion;
      return {
        says: t('chat.meeting.news.motion', { motion: sayMotion(news.motion, t) }),
        more: [proposal, reason].filter(Boolean).join('\n\n') || undefined,
      };
    }
    case 'motion:resolved':
      return { says: sayResult(news, words) };
    case 'breakout:queued':
      return { says: t('chat.meeting.news.groupNext', { names: namesOf(news.participantIds), topic: news.topic }) };
    case 'breakout:started':
      return { says: t('chat.meeting.news.group', { names: namesOf(news.participantIds), topic: news.topic }) };
    case 'breakout:completed':
      return { says: t('chat.meeting.news.groupBack', { names: namesOf(news.participantIds) }), more: news.summary };
    case 'meeting:resumed':
      return { says: t('chat.meeting.news.goesOn') };
    case 'meeting:completed':
      return { says: t(news.endedBy ? `chat.meeting.news.over.${news.endedBy}` : 'chat.meeting.news.over') };
    case 'meeting:cancelled':
      return { says: t('chat.meeting.news.stopped') };
    case 'meeting:paused':
      return { says: t('chat.meeting.news.waits') };
    case 'meeting:error':
      return { says: withReason(t('chat.meeting.news.cannotGoOn'), sayWhy(news, t)) };
    default:
      return undefined;
  }
}
