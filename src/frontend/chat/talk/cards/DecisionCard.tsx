'use client';

import InsertDriveFileOutlined from '@mui/icons-material/InsertDriveFileOutlined';
import TerminalRounded from '@mui/icons-material/TerminalRounded';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import type { Matter, MatterOptions } from '@/shared/types/chatPage';
import { AskCard, LineCard, Mark } from './Card';
import { ErrorDetails } from './ErrorDetails';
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
  const { t, tp, formatDate } = useI18n();
  const { from, problem, answer, offers } = useMatter(matter);
  const { button, choice } = useOtherAi({
    chatId: matter.helper ?? matter.chat, onChanged: () => answer({ action: 'retry' }),
  });
  const { error, ai, startedAt, output, files = [], fileCount = files.length, tool, app, arguments: args } = (matter.options ?? {}) as MatterOptions['decision'];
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
      {output && (
        <div>
          <LineCard id={`output:${matter.id}`} mark={<Mark icon={TerminalRounded} />} words={t('chat.card.lastOutput')}>
            <pre className={styles.code} tabIndex={0}>{output}</pre>
          </LineCard>
        </div>
      )}
      {files.length > 0 && (
        <div>
          <LineCard id={`files:${matter.id}`} mark={<Mark icon={InsertDriveFileOutlined} />} words={tp('chat.card.filesSince', fileCount)}>
            <pre className={styles.code} tabIndex={0}>{[...files, ...(fileCount > files.length ? ['…'] : [])].join('\n')}</pre>
          </LineCard>
        </div>
      )}
      {details && <ErrorDetails id={matter.id} text={details} />}
      {choice}
    </AskCard>
  );
}
