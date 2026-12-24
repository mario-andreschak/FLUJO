'use client';

import { useI18n } from '@/frontend/contexts/I18nContext';
import type { SecondOpinion } from '../../api';
import { LineCard, Working } from './Card';
import { WorkButtons } from './WorkButtons';

/** Other AIs that read this chat now. What they say then stands in the talk. */
export function SecondOpinions({ opinions, onStop }: {
  opinions: readonly SecondOpinion[];
  onStop: (id: string) => Promise<void>;
}) {
  const { t, formatList } = useI18n();
  return opinions.map(({ id, participantNames }) => (
    <LineCard
      key={id}
      id={`opinion:${id}`}
      mark={<Working />}
      words={t('chat.card.askingOthers', { names: formatList(participantNames) })}
    >
      <WorkButtons actions={[{ name: 'chat.card.stop', run: () => onStop(id) }]} />
    </LineCard>
  ));
}
