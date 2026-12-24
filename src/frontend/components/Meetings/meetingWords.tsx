import { Alert, type AlertProps } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { SECOND_OPINION_TITLE, type MeetingErrorCode, type MeetingRecord } from '@/shared/types/meeting';

type Translate = ReturnType<typeof useI18n>['t'];

const ERROR_WORDS: Record<MeetingErrorCode, TranslationKey> = {
  'answer-cut-off': 'meetings.error.answerCutOff',
  'round-cut-off': 'meetings.error.roundCutOff',
  'waiting-for-guests': 'meetings.error.waitingForGuests',
};

/** Why something did not work, in the reader's language where FLUJO saved what happened. */
export function meetingErrorText({ error, errorCode }: { error: string; errorCode?: MeetingErrorCode }, t: Translate): string {
  const words = errorCode && ERROR_WORDS[errorCode];
  return words ? t(words) : error;
}

/** The title of a meeting. A second opinion without a question has none of its own. */
export function meetingTitle({ title, origin }: Pick<MeetingRecord, 'title' | 'origin'>, t: Translate): string {
  return origin && !origin.ask && title === SECOND_OPINION_TITLE ? t('chat.consult.cardTitle') : title;
}

export function MeetingErrorAlert({ meeting: { error, errorCode }, sx }: { meeting: Pick<MeetingRecord, 'error' | 'errorCode'>; sx?: AlertProps['sx'] }) {
  const { t } = useI18n();
  if (!error) return null;
  return <Alert severity={errorCode === 'waiting-for-guests' ? 'info' : 'error'} sx={sx}>{meetingErrorText({ error, errorCode }, t)}</Alert>;
}
