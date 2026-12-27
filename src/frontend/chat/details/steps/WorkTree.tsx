'use client';

import { CutText, QuietButton, Raw } from '@/frontend/components/ui';
import { WhatStepDid } from '@/frontend/components/WhatStepDid/WhatStepDid';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { appNameInWords } from '@/frontend/utils/shippedApps';
import { sayStep, stepLineOf } from '@/shared/utils/stepLineOf';
import { isHeldBeforeStep, withNames } from '../../store';
import { useChatStore } from '../../store/react';
import { useCostWords } from '../Cost';
import { Buttons, EarlierWork, Fold, Mark, Quiet, Took, Trouble, Waiting } from '../pieces';
import { useDetails } from '../place';
import type { TalkForDetails, WorkStep, WorkTurn } from '../types';
import { useUsage } from '../useUsage';
import { useWork, type Work } from '../useWork';
import styles from './WorkTree.module.css';

interface TreeProps {
  talk: TalkForDetails;
  /** Helpers work in the folder of this chat. */
  openedChatId: string;
}

function HelperWork({ chatId, name, ...rest }: TreeProps & { chatId: string; name: string }) {
  const { t } = useI18n();
  const { openItem } = useDetails();
  const costWords = useCostWords();
  const work = useWork(chatId, rest.talk);
  const cost = costWords(useUsage(chatId, work.isWorking).value?.usage);
  return (
    <>
      <Buttons>
        <QuietButton size="small" onClick={() => openItem({ kind: 'chat', id: chatId, title: name })}>
          {t('chat.details.steps.readChat')}
        </QuietButton>
      </Buttons>
      {cost && <Quiet>{cost}</Quiet>}
      <WorkTree work={work} {...rest} />
    </>
  );
}

function Step({ step, ...rest }: TreeProps & { step: WorkStep }) {
  const { t } = useI18n();
  const folder = useChatStore(state => state.chats.get(rest.openedChatId)?.setup?.folder?.path);
  const shownApp = step.appShownAs ?? step.app;
  const sentence = stepLineOf({
    ...step, helperName: step.helpers[0]?.name, appShownAs: shownApp && appNameInWords(shownApp, t, step.appBaseName),
  }, folder);
  return (
    <li>
      <Fold
        title={(
          <>
            <Mark state={step.state} />
            <CutText className={styles.line}>{sayStep(sentence, t, step.state === 'working' || step.state === 'paused')}</CutText>
            {step.state !== 'paused' && (
              <Took from={step.startedAt} to={step.state === 'working' ? undefined : step.endedAt ?? step.startedAt} />
            )}
          </>
        )}
      >
        {step.helpers.map(({ chat, name = t('chat.details.helper') }) => (
          <Fold key={chat} title={name} startsOpen={step.helpers.length === 1}>
            <HelperWork chatId={chat} name={name} {...rest} />
          </Fold>
        ))}
        <WhatStepDid step={step} result={step.result} failed={step.state === 'failed'} />
        <Fold title={t('chat.details.steps.raw')}>
          <Quiet>{step.toolName}</Quiet>
          {step.arguments && <Raw text={step.arguments} label={t('chat.details.steps.sent')} />}
          {step.result !== undefined && <Raw text={step.result} label={t('chat.details.steps.answer')} />}
        </Fold>
      </Fold>
    </li>
  );
}

function StepsOf({ turn, ...rest }: TreeProps & { turn: WorkTurn }) {
  const { t } = useI18n();
  const isHeld = useChatStore(state => isHeldBeforeStep(state, rest.openedChatId));
  if (!turn.steps.length) {
    return <Quiet>{t(!turn.live ? 'chat.details.steps.none' : isHeld ? 'chat.talk.state.test' : 'chat.details.steps.thinking')}</Quiet>;
  }
  return <ul className={styles.steps}>{turn.steps.map(step => <Step key={step.id} step={step} {...rest} />)}</ul>;
}

/** The work of one chat, the newest turn first. */
export function WorkTree({ work: { copy, turns, earlier }, ...rest }: TreeProps & { work: Work }) {
  const { t, tp } = useI18n();
  return (
    <>
      <Waiting copy={copy} />
      {copy.value && !turns.length && <Quiet>{t('chat.details.steps.none')}</Quiet>}
      {turns.toReversed().map((turn, index) => (
        <Fold
          key={turn.key}
          startsOpen={index === 0}
          title={(
            <>
              <CutText className={styles.asked}>{withNames(turn.request?.text ?? '').text || t('chat.details.steps.work')}</CutText>
              <span className={styles.count}>{tp('chat.talk.stepCount', turn.steps.length)}</span>
              <Took from={turn.startedAt} to={turn.live ? undefined : turn.endedAt} />
            </>
          )}
        >
          <StepsOf turn={turn} {...rest} />
        </Fold>
      ))}
      <EarlierWork label={t('chat.details.steps.earlier')} earlier={earlier} />
    </>
  );
}
