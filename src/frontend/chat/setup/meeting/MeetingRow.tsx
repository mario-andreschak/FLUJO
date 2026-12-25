'use client';

import CheckRounded from '@mui/icons-material/CheckRounded';
import ForumOutlined from '@mui/icons-material/ForumOutlined';
import { ItemRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { ChatSetup } from '@/shared/types/chatPage';
import { isMeeting } from '../answerers';

/** The choice to let several answer, or who they are when that is chosen. */
export function MeetingRow({ setup: { answerer, meeting }, onOpen }: { setup: ChatSetup; onOpen: () => void }) {
  const { t, formatList } = useI18n();
  const isChosen = isMeeting(answerer);
  return (
    <ItemRow
      leading={<ForumOutlined />}
      primary={t('chat.meeting.title')}
      secondary={isChosen && meeting?.participants.length
        ? formatList(meeting.participants.map(({ name }) => name))
        : t('chat.meeting.help')}
      selected={isChosen}
      trailing={isChosen && <CheckRounded color="primary" fontSize="small" />}
      onSelect={onOpen}
    />
  );
}
