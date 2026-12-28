'use client';

import CompressRounded from '@mui/icons-material/CompressRounded';
import { RichText } from '@/frontend/components/ui/RichText';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { COMPACTION_SUMMARY_MARKER } from '@/shared/summaryMarker';
import { textOf } from '../messageContent';
import { LineCard, Mark } from './Card';

export function SummaryCard({ message }: { message: FlujoChatMessage }) {
  const { t } = useI18n();
  const summary = textOf(message).slice(COMPACTION_SUMMARY_MARKER.length).trim();
  return (
    <div data-message={message.id}>
      <LineCard id={`summary:${message.id}`} mark={<Mark icon={CompressRounded} />} words={t('chat.card.summarized')} isWhole>
        {summary && <RichText text={summary} />}
      </LineCard>
    </div>
  );
}
