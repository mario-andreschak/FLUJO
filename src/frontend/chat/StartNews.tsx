'use client';

import { useState } from 'react';
import { TicketsSection, useOpenTickets } from '@/frontend/components/Tickets/TicketsSection';
import { MainThingIsElsewhere, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useOptionalTheme } from '@/frontend/contexts/ThemeContext';
import { Notices } from './setup/Notices';
import { WhatGoesOn } from './setup/WhatGoesOn';
import { problemId, type ChatPageState } from './store';
import { useChatStore } from './store/react';
import { MatterCard } from './talk/cards/MatterCard';
import styles from './Start.module.css';

const areChatsKnown = ({ list, mattersLoaded, problems }: ChatPageState) =>
  (list.loaded || problems.has(problemId('list'))) && (mattersLoaded || problems.has(problemId('matters')));

/**
 * What stands below the message box of a new chat. What waits for the person comes at once, so nothing moves away from
 * somebody who has begun to read or to answer. What may come later stands last.
 */
export function StartNews({ isAsking, onAsk, onOpenChat }: {
  /** The page asks who should answer. Nothing else wants an answer meanwhile. */
  isAsking: boolean;
  onAsk: (words: string, chatId?: string) => void;
  onOpenChat: (chatId: string) => void;
}) {
  const { t } = useI18n();
  const { landscapeMode } = useOptionalTheme();
  const tickets = useOpenTickets();
  const isKnown = useChatStore(areChatsKnown) && (tickets.value !== undefined || tickets.failure !== undefined);
  const [isShown, setIsShown] = useState(isKnown);
  if (isKnown && !isShown) setIsShown(true);
  if (!isShown) return null;

  return (
    <>
      <MainThingIsElsewhere value={true}>
        <WhatGoesOn renderMatter={matter => <MatterCard matter={matter} />} onOpenChat={onOpenChat} />
      </MainThingIsElsewhere>
      <div className={styles.notices}><TicketsSection tickets={tickets} onAsk={onAsk} /></div>
      {landscapeMode !== 'off' && <QuietButton href="/world">{t('settings.worldOpen')}</QuietButton>}
      {!isAsking && <div className={styles.notices}><Notices /></div>}
    </>
  );
}
