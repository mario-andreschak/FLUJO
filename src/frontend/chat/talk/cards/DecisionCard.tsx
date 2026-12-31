'use client';

import { useState } from 'react';
import without from 'lodash/without';
import InsertDriveFileOutlined from '@mui/icons-material/InsertDriveFileOutlined';
import TerminalRounded from '@mui/icons-material/TerminalRounded';
import { fleetErrorWords, machineOfError } from '@/frontend/components/Chat/fleetTexts';
import { isMachineMissing } from '@/frontend/components/Fleet/problemWords';
import ShowMachine from '@/frontend/components/Fleet/ShowMachine';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatAddress } from '@/frontend/utils/chatAddresses';
import { endedWords } from '@/frontend/utils/waitingWords';
import type { TranslationKey } from '@/frontend/i18n';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import { HOST_ACCESS_REQUIRED } from '@/shared/types/accountRules';
import type { Matter, MatterOptions } from '@/shared/types/chatPage';
import type { ChatPageState } from '../../store';
import { useChatActions, useChatStore } from '../../store/react';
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

/** The open questions whether a call happened that FLUJO was closed in. */
const cutOffCalls = ({ matters }: ChatPageState): string[] => [...matters.values()].flatMap(({ id, kind, options, machine, answeredAt }) =>
  kind === 'decision' && !machine && answeredAt === undefined && (options as MatterOptions['decision'] | undefined)?.startedAt ? [id] : []);

/** Work stopped, and only the person can say how it goes on. `onPutAway`: where it stands beside others, it is put away as in the list. */
export function DecisionCard({ matter, onPutAway }: { matter: Matter; onPutAway?: () => void }) {
  const { t, tp, formatDayAndTime, formatNumber, locale } = useI18n();
  const { from, problem, answer, offers } = useMatter(matter);
  const { answerMatter } = useChatActions();
  const cutOff = useChatStore(cutOffCalls);
  const [isForAll, setIsForAll] = useState(false);
  const answerer = useChatStore(state => state.chats.get(matter.helper ?? matter.chat)?.setup?.answerer);
  const { button, choice } = useOtherAi({
    chatId: matter.helper ?? matter.chat, onChanged: () => answer({ action: 'retry' }),
  });
  const {
    error, recovery, ai = answerer?.kind === 'ai' ? answerer : undefined, agent, startedAt, output, files = [], fileCount = files.length, tool, app, arguments: args,
  } = (matter.options ?? {}) as MatterOptions['decision'];
  const ended = endedWords({ lastError: error, recovery, source: matter.source }, { t, locale });
  const itsAgent = answerer?.kind === 'agent' ? answerer.id : agent;
  const isForOthers = error?.code === HOST_ACCESS_REQUIRED;
  const machine = fleetErrorWords(error?.fleet, t, locale);
  const lacksApp = error?.app;
  const call = tool ? { tool, app, arguments: args } : undefined;
  const request = call && toolRequestOf(call, t);
  const details = error && [
    machine?.details ?? error.message, error.code, error.httpStatus && `HTTP ${error.httpStatus}`,
    error.details && JSON.stringify(error.details, null, 2),
  ].filter(Boolean).join('\n');
  const isHere = !matter.machine;
  const itsMachine = isHere ? machineOfError(error?.fleet) : undefined;
  const isMachineFirst = isMachineMissing(itsMachine?.code);
  const canSignIn = !ended?.isInAi && !machine && !lacksApp && !isForOthers && recovery?.classification !== 'interrupted'
    && ['authentication', 'authorization', 'configuration'].includes(error?.errorClass ?? '');
  const isMeeting = matter.source === 'meeting' && !matter.actions.length;
  const help = ended ? (offers('retry') || !ended.isHelpToTryAgain) && ended.help : isMeeting && t('chat.meeting.openHelp');
  const solution = !isHere ? undefined
    : isMeeting ? { label: t('chat.meeting.open'), href: chatAddress(matter.chat) }
      : canSignIn || ended?.isInAi ? { label: t('chat.card.openAi'), href: ai ? `/models?edit=${encodeURIComponent(ai.id)}${canSignIn ? '&repair=key' : ''}` : '/models' }
        : lacksApp ? { label: t('automations.fix.app', { app: lacksApp.app }), href: magicLinkPath({ kind: 'mcp-server', id: lacksApp.app }) }
          : ended?.isInAgent ? {
            label: t('chat.setup.openAgent'),
            href: itsAgent ? magicLinkPath({ kind: 'flow-editor', id: itsAgent, ...(error?.nodeId && { extra: { step: error.nodeId } }) }) : '/flows',
          }
            : undefined;
  const [first, ...others] = onPutAway ? without(matter.actions, 'put-away') : matter.actions;
  const isOneOfMany = startedAt !== undefined && isHere && cutOff.length > 1;
  const decide = (action: string) => {
    if (isOneOfMany && isForAll) for (const id of cutOff) void answerMatter(id, { action });
    else answer({ action });
  };
  const words = (action: string) => actions[action] ? t(actions[action]) : action;
  return (
    <AskCard
      from={from}
      tone={ended ? 'failed' : 'needs-you'}
      title={ended?.title ?? (startedAt ? t('chat.card.cutOff') : matter.text)}
      why={[
        help || (startedAt ? t('chat.card.cutOffHelp', { time: formatDayAndTime(startedAt) }) : matter.why),
        recovery?.sideEffectWarning && t('chat.card.mayHaveHappened'),
      ].filter(Boolean).join(' ') || undefined}
      problem={problem}
      buttons={!choice && (
        <>
          {itsMachine && isMachineFirst && <ShowMachine isMain away={itsMachine} />}
          {solution && <MainButton href={solution.href}>{solution.label}</MainButton>}
          {first && (solution || isMachineFirst
            ? <QuietButton onClick={() => decide(first)}>{words(first)}</QuietButton>
            : <MainButton onClick={() => decide(first)}>{words(first)}</MainButton>)}
          {others.map(action => (
            <QuietButton key={action} onClick={() => decide(action)}>{words(action)}</QuietButton>
          ))}
          {itsMachine && !isMachineFirst && <ShowMachine away={itsMachine} />}
          {onPutAway && <QuietButton onClick={onPutAway}>{t('chat.card.putAway')}</QuietButton>}
          {error && !isForOthers && !lacksApp && !ended?.isInAgent && isHere && offers('retry') && button}
        </>
      )}
    >
      {ended?.said && <p className={styles.small}>{ended.said}</p>}
      {call && <p className={styles.small}>{toolWithApp(call, t)}</p>}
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
      {isOneOfMany && (
        <label className={styles.choice}>
          <input type="checkbox" checked={isForAll} onChange={event => setIsForAll(event.target.checked)} />
          <span>{t('chat.card.sameForAll', { count: formatNumber(cutOff.length) })}</span>
        </label>
      )}
      {choice}
    </AskCard>
  );
}
