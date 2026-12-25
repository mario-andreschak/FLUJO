'use client';

import { useState } from 'react';
import InfoOutlined from '@mui/icons-material/InfoOutlined';
import { fleetErrorWords } from '@/frontend/components/Chat/fleetTexts';
import { copyText } from '@/frontend/components/shared/CopyLinkButton';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { endedWords } from '@/frontend/utils/waitingWords';
import type { TranslationKey } from '@/frontend/i18n';
import { HOST_ACCESS_REQUIRED } from '@/shared/types/accounts';
import type { Matter, MatterOptions } from '@/shared/types/chatPage';
import { useChatStore } from '../../store/react';
import { AskCard, LineCard, Mark } from './Card';
import { useMatter } from './matterCards';
import { useOtherAi } from './OtherAi';
import { toolRequestOf, toolWithApp } from './request';
import { RequestView } from './RequestView';
import styles from './Cards.module.css';

const actions: Record<string, TranslationKey> = {
  retry: 'chat.talk.tryAgain',
  happened: 'chat.card.itHappened',
  again: 'chat.card.doAgain',
  stop: 'chat.card.stop',
  'put-away': 'chat.card.putAway',
};

/** Work stopped, and only the person can say how it goes on. */
export function DecisionCard({ matter }: { matter: Matter }) {
  const { t, locale } = useI18n();
  const { from, problem, answer, offers } = useMatter(matter);
  const [isCopied, setIsCopied] = useState(false);
  const answerer = useChatStore(state => {
    const chosen = state.chats.get(matter.helper ?? matter.chat)?.setup?.answerer;
    return chosen?.kind === 'ai' ? chosen : undefined;
  });
  const { button, choice } = useOtherAi({
    chatId: matter.helper ?? matter.chat, onChanged: () => answer({ action: 'retry' }),
  });
  const { error, recovery, ai = answerer, tool, app, arguments: args } = (matter.options ?? {}) as MatterOptions['decision'];
  const wasClosed = recovery?.classification === 'interrupted';
  const isForOthers = error?.code === HOST_ACCESS_REQUIRED;
  const kind = wasClosed || isForOthers ? undefined : error && (error.errorClass ?? 'unknown');
  const machine = fleetErrorWords(error?.fleet, t, locale);
  const call = tool ? { tool, app, arguments: args } : undefined;
  const request = call && toolRequestOf(call);
  const details = error && [
    machine?.details ?? error.message, error.code, error.httpStatus && `HTTP ${error.httpStatus}`,
    error.details && JSON.stringify(error.details, null, 2),
  ].filter(Boolean).join('\n');
  const isHere = !matter.machine;
  const canSignIn = isHere && (kind === 'authentication' || kind === 'authorization' || kind === 'configuration');
  const [first, ...others] = matter.actions;
  const words = (action: string) => actions[action] ? t(actions[action]) : action;
  return (
    <AskCard
      from={from}
      tone={error || wasClosed ? 'failed' : 'needs-you'}
      title={machine?.message ?? endedWords({ lastError: error, recovery }, t) ?? matter.text}
      why={[
        machine ? machine.said : kind ? t(`chat.card.errorHelp.${kind}`) : matter.why,
        recovery?.sideEffectWarning && t('chat.card.mayHaveHappened'),
      ].filter(Boolean).join(' ') || undefined}
      problem={problem}
      buttons={!choice && (
        <>
          {canSignIn && (
            <MainButton href={ai ? `/models?edit=${encodeURIComponent(ai.id)}` : '/models'}>{t('chat.card.openAi')}</MainButton>
          )}
          {first && (canSignIn
            ? <QuietButton onClick={() => answer({ action: first })}>{words(first)}</QuietButton>
            : <MainButton onClick={() => answer({ action: first })}>{words(first)}</MainButton>)}
          {others.map(action => (
            <QuietButton key={action} onClick={() => answer({ action })}>{words(action)}</QuietButton>
          ))}
          {error && !isForOthers && isHere && offers('retry') && button}
        </>
      )}
    >
      {call && <p className={styles.small}>{toolWithApp(call)}</p>}
      {request?.whole && <RequestView id={matter.id} request={request} />}
      {details && (
        <div>
          <LineCard id={`details:${matter.id}`} mark={<Mark icon={InfoOutlined} />} words={t('chat.page.errorDetails')}>
            <pre className={styles.code}>{details}</pre>
            <QuietButton onClick={() => void copyText(details).then(setIsCopied)}>
              {t(isCopied ? 'chat.talk.copied' : 'chat.talk.copy')}
            </QuietButton>
          </LineCard>
        </div>
      )}
      {choice}
    </AskCard>
  );
}
