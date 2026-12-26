'use client';

import InsertDriveFileOutlined from '@mui/icons-material/InsertDriveFileOutlined';
import TerminalRounded from '@mui/icons-material/TerminalRounded';
import { fleetErrorWords } from '@/frontend/components/Chat/fleetTexts';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { endedWords } from '@/frontend/utils/waitingWords';
import type { TranslationKey } from '@/frontend/i18n';
import { HOST_ACCESS_REQUIRED } from '@/shared/types/accounts';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import type { Matter, MatterOptions } from '@/shared/types/chatPage';
import { useChatStore } from '../../store/react';
import { isQuickChatFlowId } from '@/utils/shared/quickChat';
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
  'put-away': 'chat.card.putAway',
};

/** Work stopped, and only the person can say how it goes on. */
export function DecisionCard({ matter }: { matter: Matter }) {
  const { t, tp, locale, formatDate } = useI18n();
  const { from, problem, answer, offers } = useMatter(matter);
  const answerer = useChatStore(state => {
    const chosen = state.chats.get(matter.helper ?? matter.chat)?.setup?.answerer;
    return chosen?.kind === 'ai' ? chosen : undefined;
  });
  const { button, choice } = useOtherAi({
    chatId: matter.helper ?? matter.chat, onChanged: () => answer({ action: 'retry' }),
  });
  const {
    error, recovery, ai = answerer, startedAt, output, files = [], fileCount = files.length, tool, app, arguments: args,
  } = (matter.options ?? {}) as MatterOptions['decision'];
  const wasClosed = recovery?.classification === 'interrupted';
  const isForOthers = error?.code === HOST_ACCESS_REQUIRED;
  const kind = wasClosed || isForOthers ? undefined : error && (error.errorClass ?? 'unknown');
  const machine = fleetErrorWords(error?.fleet, t, locale);
  const lacksApp = error?.app;
  const agentToOpen = lacksApp?.kind === 'app-missing' && lacksApp.agentId && !isQuickChatFlowId(lacksApp.agentId) ? lacksApp.agentId : undefined;
  const call = tool ? { tool, app, arguments: args } : undefined;
  const request = call && toolRequestOf(call);
  const details = error && [
    machine?.details ?? error.message, error.code, error.httpStatus && `HTTP ${error.httpStatus}`,
    error.details && JSON.stringify(error.details, null, 2),
  ].filter(Boolean).join('\n');
  const isHere = !matter.machine;
  const canSignIn = !lacksApp && (kind === 'authentication' || kind === 'authorization' || kind === 'configuration');
  const solution = !isHere ? undefined
    : canSignIn ? { label: t('chat.card.openAi'), href: ai ? `/models?edit=${encodeURIComponent(ai.id)}` : '/models' }
      : lacksApp && lacksApp.kind !== 'app-missing' ? { label: t('automations.fix.app', { app: lacksApp.app }), href: magicLinkPath({ kind: 'mcp-server', id: lacksApp.app }) }
        : agentToOpen ? { label: t('automations.fix.otherApp'), href: magicLinkPath({ kind: 'flow', id: agentToOpen }) }
          : undefined;
  const [first, ...others] = matter.actions;
  const words = (action: string) => actions[action] ? t(actions[action]) : action;
  return (
    <AskCard
      from={from}
      tone={error || wasClosed ? 'failed' : 'needs-you'}
      title={machine?.message ?? endedWords({ lastError: error, recovery }, t) ?? (startedAt ? t('chat.card.cutOff') : matter.text)}
      why={[
        machine ? machine.said : lacksApp ? t(`chat.card.errorHelp.${lacksApp.kind}`) : kind ? t(`chat.card.errorHelp.${kind}`)
          : startedAt ? t('chat.card.cutOffHelp', { time: formatDate(startedAt, { dateStyle: 'medium', timeStyle: 'short' }) }) : matter.why,
        recovery?.sideEffectWarning && t('chat.card.mayHaveHappened'),
      ].filter(Boolean).join(' ') || undefined}
      problem={problem}
      buttons={!choice && (
        <>
          {solution && <MainButton href={solution.href}>{solution.label}</MainButton>}
          {first && (solution
            ? <QuietButton onClick={() => answer({ action: first })}>{words(first)}</QuietButton>
            : <MainButton onClick={() => answer({ action: first })}>{words(first)}</MainButton>)}
          {others.map(action => (
            <QuietButton key={action} onClick={() => answer({ action })}>{words(action)}</QuietButton>
          ))}
          {error && !isForOthers && !lacksApp && isHere && offers('retry') && button}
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
