'use client';

import { useLayoutEffect } from 'react';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useChatStore } from '../../store/react';
import { Quiet, Section, sectionId } from '../pieces';
import { useDetails } from '../place';
import type { PartProps } from '../types';
import { hasNothing } from '../useServerCopy';
import { Goal, useGoal } from './Goal';
import { Helpers } from './Helpers';
import { Teams, useTeams } from './Teams';
import { Todos } from './Todos';
import { useHelpers } from './useHelpers';
import { useWorkflowRuns, Workflows } from './Workflows';
import styles from './Progress.module.css';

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
  const teams = useTeams(chatId);
  const workflows = useWorkflowRuns(chatId);
  const helpers = useHelpers(chatId);
  const parent = useChatStore(state => state.rows.get(chatId)?.parentConversationId);
  const hasTodos = useChatStore(state => Boolean(state.chats.get(chatId)?.todos?.length));
  const copies = [goal, teams, workflows, helpers];
  useWayToSection();
  /** All of it comes at once, so nothing moves away from somebody who has begun to read. */
  if (copies.some(({ value, problem }) => value === undefined && problem === undefined)) {
    return <Quiet>{t('chat.details.loading')}</Quiet>;
  }
  return (
    <div className={styles.progress}>
      <Todos chatId={chatId} />
      <div className={goal.value ? undefined : styles.last}><Goal chatId={chatId} copy={goal} /></div>
      <Teams copy={teams} />
      <Workflows copy={workflows} />
      <Helpers copy={helpers} />
      {!hasTodos && copies.every(hasNothing) && <Quiet>{t('chat.details.nothingYet')}</Quiet>}
      <div className={styles.last}>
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
      </div>
    </div>
  );
}
