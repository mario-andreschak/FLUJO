'use client';

import { useLayoutEffect } from 'react';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useChatStore } from '../../store/react';
import { Buttons, Quiet, Section, sectionId } from '../pieces';
import { useDetails } from '../place';
import type { PartProps } from '../types';
import { hasNothing } from '../useServerCopy';
import { AllowedHere } from './AllowedHere';
import { Goal, useGoal } from './Goal';
import { Helpers } from './Helpers';
import { Teams, useTeams } from './Teams';
import { Todos } from './Todos';
import { useHelpers } from './useHelpers';
import { useWorkflowRuns, Workflows } from './Workflows';
import styles from './Progress.module.css';

/** Something outside led to a section here. It comes into view when all of them are there. */
function useWayToSection(isLoaded: boolean) {
  const { call } = useDetails();
  useLayoutEffect(() => {
    if (!isLoaded || !call?.section) return;
    const heading = document.getElementById(sectionId(call.section));
    heading?.scrollIntoView({ block: 'start' });
    heading?.focus({ preventScroll: true });
  }, [isLoaded, call]);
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
  const isConnected = Boolean(parent || helpers.value?.length);
  const copies = [goal, teams, workflows, helpers];
  /** What stands below the to-do list comes at once, so nothing moves away from somebody who has begun to read. */
  const isLoaded = copies.every(({ value, problem }) => value !== undefined || problem !== undefined);
  useWayToSection(isLoaded);
  /** What nobody has set yet stands behind what goes on. Its key lets it move there and back without starting anew. */
  const aim = <Goal key="goal" chatId={chatId} copy={goal} />;
  return (
    <div className={styles.progress}>
      <Todos chatId={chatId} />
      {isLoaded ? (
        <>
          {goal.value && aim}
          <Teams copy={teams} />
          <Workflows copy={workflows} />
          <Helpers copy={helpers} />
          {!hasTodos && copies.every(hasNothing) && <Quiet>{t('chat.details.nothingYet')}</Quiet>}
          <AllowedHere chatId={chatId} />
          {!goal.value && aim}
          {isConnected && (
            <Section title={t('chat.details.connected')}>
              <Buttons>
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
              </Buttons>
            </Section>
          )}
        </>
      ) : <Quiet>{t('chat.details.loading')}</Quiet>}
    </div>
  );
}
