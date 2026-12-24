'use client';

import { useEffect } from 'react';
import { CutText, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { stepLineOf } from '@/shared/utils/stepLineOf';
import { problemId } from '../../store';
import { useChatActions, useChatStore } from '../../store/react';
import { useCostWords } from '../Cost';
import { Buttons, Fold, Mark, Quiet, Raw, Took } from '../pieces';
import { useDetails } from '../place';
import type { PartProps, WorkStep, WorkTurn } from '../types';
import { useChangesOf } from '../useServerCopy';
import { useUsage } from '../useUsage';
import { useWork } from '../useWork';
import styles from './WorkTree.module.css';

interface TreeProps extends PartProps {
  /** The chat the page follows. What its helpers do is heard there. */
  openedChatId?: string;
}

function HelperWork({ chatId, name, talk, openedChatId }: TreeProps & { name: string; openedChatId: string }) {
  const { t } = useI18n();
  const { readBeside } = useChatActions();
  const { openItem } = useDetails();
  const costWords = useCostWords();
  const version = useChangesOf(openedChatId, 'helpers');
  const cost = costWords(useUsage(chatId, version).value?.usage);
  const problem = useChatStore(state => state.problems.get(problemId('chat', chatId)));
  useEffect(() => void readBeside(chatId), [readBeside, chatId, version]);
  return (
    <>
      <Buttons>
        <QuietButton size="small" onClick={() => openItem({ kind: 'chat', id: chatId, title: name })}>
          {t('chat.details.steps.readChat')}
        </QuietButton>
      </Buttons>
      {cost && <Quiet>{cost}</Quiet>}
      {problem && <Quiet>{t('chat.details.notReadYet')}</Quiet>}
      <WorkTree chatId={chatId} talk={talk} openedChatId={openedChatId} />
    </>
  );
}

function Step({ step, chatId, talk, openedChatId = chatId }: TreeProps & { step: WorkStep }) {
  const { t } = useI18n();
  const folder = useChatStore(state => state.chats.get(openedChatId)?.setup?.folder?.path);
  const { key, values } = stepLineOf({ ...step, helperName: step.helpers[0]?.name }, folder);
  return (
    <li>
      <Fold
        title={(
          <>
            <Mark state={step.state} />
            <CutText className={styles.line}>{t(key, values)}</CutText>
            <Took from={step.startedAt} to={step.state === 'working' ? undefined : step.endedAt ?? step.startedAt} />
          </>
        )}
      >
        {step.helpers.map(({ chat, name = t('chat.details.helper') }) => (
          <Fold key={chat} title={name} startsOpen={step.helpers.length === 1}>
            <HelperWork chatId={chat} name={name} talk={talk} openedChatId={openedChatId} />
          </Fold>
        ))}
        <Fold title={t('chat.details.steps.raw')}>
          <Quiet>{step.toolName}</Quiet>
          <Raw text={step.arguments ?? ''} label={t('chat.details.steps.sent')} />
          {step.result !== undefined && <Raw text={step.result} label={t('chat.details.steps.answer')} />}
        </Fold>
      </Fold>
    </li>
  );
}

function StepsOf({ turn, ...rest }: TreeProps & { turn: WorkTurn }) {
  const { t } = useI18n();
  if (!turn.steps.length) return <Quiet>{t(turn.live ? 'chat.details.steps.thinking' : 'chat.details.steps.none')}</Quiet>;
  return <ul className={styles.steps}>{turn.steps.map(step => <Step key={step.id} step={step} {...rest} />)}</ul>;
}

/** The work of one chat, the newest turn first. */
export function WorkTree(props: TreeProps) {
  const { t, tp } = useI18n();
  const { turns, isRead, readEarlier } = useWork(props.chatId, props.talk);
  if (!turns.length) return <Quiet>{t(isRead ? 'chat.details.steps.none' : 'chat.details.loading')}</Quiet>;
  return (
    <>
      {turns.toReversed().map((turn, index) => (
        <Fold
          key={turn.key}
          startsOpen={index === 0}
          title={(
            <>
              <CutText className={styles.asked}>{turn.request?.text || t('chat.details.steps.work')}</CutText>
              <span className={styles.count}>{tp('chat.talk.stepCount', turn.steps.length)}</span>
              <Took from={turn.startedAt} to={turn.live ? undefined : turn.endedAt} />
            </>
          )}
        >
          <StepsOf turn={turn} {...props} />
        </Fold>
      ))}
      {readEarlier && <QuietButton size="small" onClick={readEarlier}>{t('chat.details.steps.earlier')}</QuietButton>}
    </>
  );
}
