'use client';

import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useChatStore } from '../../store/react';
import { Origin } from './Origin';
import { Meeting } from '../meeting/Meeting';
import { Buttons, Quiet, Section } from '../pieces';
import { useDetails } from '../place';
import type { PartProps } from '../types';
import { hasNothing } from '../useServerCopy';
import { useWayToSection } from '../useWayToSection';
import { AllowedHere } from './AllowedHere';
import { Goal, useGoal } from './Goal';
import { Helpers } from './Helpers';
import { Teams, useTeams } from './Teams';
import { Todos } from './Todos';
import { useHelpers } from './useHelpers';
import { useWorkflowRuns, Workflows } from './Workflows';
import styles from './Progress.module.css';

/** How far the work is: what is to be done, who works on it, and what the person can do about it. */
export default function Progress(props: PartProps) {
  const { isMeeting } = useDetails();
  return isMeeting ? <Meeting {...props} /> : <ProgressOfWork {...props} />;
}

function ProgressOfWork({ chatId }: PartProps) {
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
          <Teams chatId={chatId} copy={teams} />
          <Workflows copy={workflows} />
          <Helpers chatId={chatId} copy={helpers} teams={teams.value} />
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
      <Origin chatId={chatId} />
    </div>
  );
}
