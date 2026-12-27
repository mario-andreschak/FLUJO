'use client';

import { useState } from 'react';
import { TicketsSection, useOpenTickets } from '@/frontend/components/Tickets/TicketsSection';
import { MainThingIsElsewhere, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useLandscapeMode } from '@/frontend/contexts/ThemeContext';
import { WORLD } from '@/frontend/components/ui/columnWidth';
import { useReading, type Reading } from '@/frontend/hooks/useReading';
import { doesSomethingGoOn } from './goesOn';
import { WhatGoesOn } from './lazily';
import { NewAnswers } from './NewAnswers';
import { Notices } from './setup/Notices';
import { SinceLastVisit } from './SinceLastVisit';
import { areChatsKnown } from './store';
import { useChatStore } from './store/react';
import styles from './Start.module.css';

const isKnown = ({ value, failure }: Pick<Reading<unknown>, 'value' | 'failure'>) => value !== undefined || failure !== undefined;

/**
 * What stands below the message box of a new chat. What waits for the person comes at once, so nothing moves away from
 * somebody who has begun to read or to answer. What may come later stands last.
 */
export function StartNews({ isAsking, hasAnswerer, onAsk, onOpenChat }: {
  /** The page asks who should answer. Nothing else wants an answer meanwhile. */
  isAsking: boolean;
  /** An AI is connected, so the World has one too. */
  hasAnswerer: boolean;
  onAsk: (words: string, chatId?: string) => void;
  onOpenChat: (chatId: string) => void;
}) {
  const { t } = useI18n();
  const landscapeMode = useLandscapeMode();
  const tickets = useOpenTickets();
  const goesOn = useChatStore(doesSomethingGoOn);
  const cards = useReading(goesOn ? 'cards' : null, WhatGoesOn.bring);
  const isReady = useChatStore(areChatsKnown) && isKnown(tickets) && (!goesOn || isKnown(cards));
  const [isShown, setIsShown] = useState(isReady);
  if (isReady && !isShown) setIsShown(true);
  if (!isShown) return null;

  return (
    <>
      <MainThingIsElsewhere value={true}>
        <SinceLastVisit />
        {goesOn && <WhatGoesOn onOpenChat={onOpenChat} />}
      </MainThingIsElsewhere>
      <div className={styles.notices}><TicketsSection tickets={tickets} onAsk={onAsk} /></div>
      <NewAnswers onOpenChat={onOpenChat} />
      {!isAsking && hasAnswerer && landscapeMode !== 'off' && <QuietButton href={WORLD}>{t('settings.worldOpen')}</QuietButton>}
      {!isAsking && <div className={styles.notices}><Notices /></div>}
    </>
  );
}
