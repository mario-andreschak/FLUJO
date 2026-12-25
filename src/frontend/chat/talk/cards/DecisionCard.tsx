'use client';

import InfoOutlined from '@mui/icons-material/InfoOutlined';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import type { Matter, MatterOptions } from '@/shared/types/chatPage';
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
};

/** Work stopped, and only the person can say how it goes on. */
export function DecisionCard({ matter }: { matter: Matter }) {
  const { t, formatDate } = useI18n();
  const { from, problem, answer, offers } = useMatter(matter);
  const { button, choice } = useOtherAi({
    chatId: matter.helper ?? matter.chat, onChanged: () => answer({ action: 'retry' }),
  });
  const { error, ai, startedAt, tool, app, arguments: args } = (matter.options ?? {}) as MatterOptions['decision'];
  const kind = error?.errorClass;
  const call = tool ? { tool, app, arguments: args } : undefined;
  const request = call && toolRequestOf(call);
  const details = error && [error.message, error.code, error.httpStatus && `HTTP ${error.httpStatus}`].filter(Boolean).join('\n');
  const isHere = !matter.machine;
  const canSignIn = isHere && (kind === 'authentication' || kind === 'authorization' || kind === 'configuration');
  const [first, ...others] = matter.actions;
  const words = (action: string) => actions[action] ? t(actions[action]) : action;
  return (
    <AskCard
      from={from}
      tone={error ? 'failed' : 'needs-you'}
      title={kind ? t(`chat.card.error.${kind}`) : startedAt ? t('chat.card.cutOff') : matter.text}
      why={kind ? t(`chat.card.errorHelp.${kind}`)
        : startedAt ? t('chat.card.cutOffHelp', { time: formatDate(startedAt, { dateStyle: 'medium', timeStyle: 'short' }) }) : matter.why}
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
          {error && isHere && offers('retry') && button}
        </>
      )}
    >
      {call && <p className={styles.small}>{toolWithApp(call)}</p>}
      {request?.whole && <RequestView id={matter.id} request={request} />}
      {details && (
        <div>
          <LineCard id={`details:${matter.id}`} mark={<Mark icon={InfoOutlined} />} words={t('chat.page.errorDetails')}>
            <pre className={styles.code}>{details}</pre>
          </LineCard>
        </div>
      )}
      {choice}
    </AskCard>
  );
}
