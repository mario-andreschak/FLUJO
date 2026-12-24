'use client';

import { useI18n } from '@/frontend/contexts/I18nContext';
import type { SecondOpinion } from '../../api';
import { LineCard, Working } from './Card';
import { WorkButtons } from './WorkButtons';

/** Other AIs that read this chat now. What they say then stands in the talk. */
export function SecondOpinions({ opinions, isAsking, onStop }: {
  opinions: readonly SecondOpinion[];
  /** Somebody is asked, and nobody knows yet who it is. */
  isAsking: boolean;
  onStop: (id: string) => Promise<void>;
}) {
  const { t, formatList } = useI18n();
  if (isAsking && !opinions.length) return <LineCard id="opinion" mark={<Working />} words={t('chat.card.askingAnother')} />;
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
