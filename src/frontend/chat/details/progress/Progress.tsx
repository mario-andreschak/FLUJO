'use client';

import { useLayoutEffect } from 'react';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useChatStore } from '../../store/react';
import { Quiet, Section, sectionId } from '../pieces';
import { useDetails } from '../place';
import type { PartProps } from '../types';
import { Goal, useGoal } from './Goal';
import { Helpers } from './Helpers';
import { Teams } from './Teams';
import { Todos } from './Todos';
import { useHelpers } from './useHelpers';
import { Workflows } from './Workflows';

/** Something outside led to a section here. It comes into view as soon as it stands there. */
function useWayToSection() {
  const { call } = useDetails();
  useLayoutEffect(() => {
    if (!call?.section) return undefined;
    const id = sectionId(call.section);
    const goThere = () => {
      const heading = document.getElementById(id);
      heading?.scrollIntoView({ block: 'start' });
      heading?.focus({ preventScroll: true });
      return heading !== null;
    };
    if (goThere()) return undefined;
    const observer = new MutationObserver(() => {
      if (goThere()) observer.disconnect();
    });
    observer.observe(document.getElementById('chat-details')!, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [call]);
}

/** How far the work is: what is to be done, who works on it, and what the person can do about it. */
export default function Progress({ chatId }: PartProps) {
  const { t } = useI18n();
  const { openItem } = useDetails();
  const goal = useGoal(chatId);
  const helpers = useHelpers(chatId);
  const parent = useChatStore(state => state.rows.get(chatId)?.parentConversationId);
  const hasNothing = useChatStore(state => !state.chats.get(chatId)?.todos?.length) && helpers.value?.length === 0;
  useWayToSection();
  return (
    <>
      <Todos chatId={chatId} />
      {goal.value && <Goal chatId={chatId} copy={goal} />}
      <Teams chatId={chatId} />
      <Workflows chatId={chatId} />
      <Helpers copy={helpers} />
      {hasNothing && <Quiet>{t('chat.details.nothingYet')}</Quiet>}
      {!goal.value && <Goal chatId={chatId} copy={goal} />}
      <Section title={t('chat.details.connected')}>
        {parent && (
          <QuietButton
            size="small"
            onClick={() => openItem({ kind: 'chat', id: parent, title: t('chat.details.startedBy') })}
          >
            {t('chat.details.openStarter')}
          </QuietButton>
        )}
        <QuietButton size="small" onClick={() => openItem({ kind: 'map', id: chatId, title: t('chat.details.connected') })}>
          {t('chat.details.openMap')}
        </QuietButton>
      </Section>
    </>
  );
}
