'use client';

import type { SvgIconComponent } from '@mui/icons-material';
import EditNoteOutlined from '@mui/icons-material/EditNoteOutlined';
import ErrorOutlineRounded from '@mui/icons-material/ErrorOutlineRounded';
import ForumOutlined from '@mui/icons-material/ForumOutlined';
import HowToVoteOutlined from '@mui/icons-material/HowToVoteOutlined';
import LockOutlined from '@mui/icons-material/LockOutlined';
import { QuietButton } from '@/frontend/components/ui';
import { RichText } from '@/frontend/components/ui/RichText';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { MeetingNews } from '@/shared/types/meeting';
import { useMeeting } from '../../store/react';
import { sayNews } from '@/frontend/utils/meetingWords';
import type { TalkTarget } from '../types';
import { LineCard, Mark } from './Card';
import styles from './Cards.module.css';

const icons: Partial<Record<MeetingNews['type'], SvgIconComponent>> = {
  'participant:error': ErrorOutlineRounded,
  'private-message': LockOutlined,
  'private-note': EditNoteOutlined,
  'motion:opened': HowToVoteOutlined,
  'motion:resolved': HowToVoteOutlined,
  'breakout:completed': ForumOutlined,
};

/** What happened in the meeting while nobody spoke. */
export function MeetingLine({ id, chatId, news, onShow }: {
  id: string;
  chatId: string;
  news: MeetingNews;
  onShow: (target: TalkTarget) => void;
}) {
  const i18n = useI18n();
  const people = useMeeting(chatId)?.participants;
  const said = sayNews(news, i18n);
  if (!said) return null;
  const icon = icons[news.type];
  if (!icon) return <p className={styles.change} data-message={id}>{said.says}</p>;
  const isStillAway = news.type === 'participant:error'
    && people?.some(({ id: one, status }) => one === news.participantId && status === 'error');
  return (
    <div data-message={id}>
      <LineCard id={id} mark={<Mark icon={icon} />} words={said.says}>
        {said.more && <RichText text={said.more} />}
      </LineCard>
      {isStillAway && (
        <QuietButton size="small" onClick={() => onShow({ kind: 'people' })}>{i18n.t('chat.meeting.somebodyElse')}</QuietButton>
      )}
    </div>
  );
}
