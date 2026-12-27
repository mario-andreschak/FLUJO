'use client';

import { useState, type ReactNode } from 'react';
import ArticleOutlined from '@mui/icons-material/ArticleOutlined';
import { whatAlwaysMeans, whyItAsks } from '@/frontend/components/approvals/words';
import { Field, MainButton, QuietButton } from '@/frontend/components/ui';
import { RichText } from '@/frontend/components/ui/RichText';
import { secretWords } from '@/frontend/components/Fleet/secretWords';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { appNameInWords } from '@/frontend/utils/shippedApps';
import type { AskedFlujoTool } from '@/shared/flujoTools';
import type { AskedCall } from '@/shared/types/approval';
import type { Matter, MatterOptions } from '@/shared/types/chatPage';
import { SEND_KEYS, type SendKeysQuestion } from '@/shared/types/fleet';
import { AskCard, LineCard, Mark } from './Card';
import { Deadline } from './Deadline';
import { flujoQuestionOf } from './flujoQuestion';
import { useMatter, useTyped } from './matterCards';
import { toolRequestOf, toolWithApp } from './request';
import { RequestView } from './RequestView';
import styles from './Cards.module.css';

interface DecideProps {
  matter: Matter;
  title: string;
  why?: string;
  yes: string;
  no: string;
  /** Asks for the words that go with the no. */
  askWhy?: string;
  /** What happens without these words. */
  withoutWords?: string;
  /** What the button "Always allow here" would allow. */
  always?: string;
  digest?: string;
  children?: ReactNode;
}

/** Yes, always yes, or no. Where the server takes a word to the AI with the no, the card asks for it. */
function Decide({ matter, title, why, yes, no, askWhy, withoutWords, always, digest, children }: DecideProps) {
  const { t } = useI18n();
  const { from, problem, answer, offers } = useMatter(matter);
  const [{ saysNo, reason }, keep] = useTyped(matter, () => ({ saysNo: false, reason: '' }));
  const [wasPressed, setPressed] = useState(false);
  const sayNo = () => {
    if (!matter.takesReason) return answer({ action: 'reject' });
    setPressed(true);
    keep({ saysNo: true, reason });
  };
  const goBack = () => {
    setPressed(true);
    keep({ saysNo: false, reason });
  };
  if (saysNo) {
    return (
      <AskCard
        key="no"
        from={from}
        title={title}
        problem={problem}
        onSubmit={() => answer({ action: 'reject', ...(reason.trim() ? { reason: reason.trim() } : {}) })}
        buttons={(
          <>
            <MainButton type="submit">{no}</MainButton>
            <QuietButton onClick={goBack}>{t('ui.back')}</QuietButton>
          </>
        )}
      >
        {children}
        <Field
          autoFocus={wasPressed}
          label={askWhy ?? t('chat.card.wordToTheAi')}
          help={withoutWords ?? t('chat.card.wordIsOptional')}
          value={reason}
          onChange={event => keep({ saysNo, reason: event.target.value })}
        />
      </AskCard>
    );
  }
  return (
    <AskCard
      key="ask"
      from={from}
      title={title}
      why={why}
      problem={problem}
      buttons={(
        <>
          <MainButton onClick={() => answer({ action: 'approve', ...(digest ? { digest } : {}) })}>{yes}</MainButton>
          {offers('always') && (
            <QuietButton onClick={() => answer({ action: 'always' })}>{t('chat.card.alwaysAllow')}</QuietButton>
          )}
          <QuietButton autoFocus={wasPressed} onClick={sayNo}>{no}</QuietButton>
        </>
      )}
    >
      {children}
      {always && <p className={styles.small}>{always}</p>}
    </AskCard>
  );
}

/** Keys and sign-ins would go to another machine and work there. */
function SendKeysCard({ matter, machine, keys }: { matter: Matter } & SendKeysQuestion) {
  const { t } = useI18n();
  return (
    <Decide
      matter={matter}
      title={t('chat.sendKeys.title', { machine })}
      why={t('chat.sendKeys.help', { machine })}
      yes={t('chat.sendKeys.yes')}
      no={t('chat.sendKeys.no')}
    >
      <ul className={styles.keys}>
        {keys.map(({ of, key }) => <li key={`${of}:${key}`}>{t('chat.sendKeys.key', { of, key: secretWords(key, t) })}</li>)}
      </ul>
    </Decide>
  );
}

/** The AI wants to change FLUJO itself. The names of tools and what they get exactly stand under the details. */
function FlujoCard({ matter, call, asks, own }: { matter: Matter; call: MatterOptions['approval']; asks: AskedCall; own: AskedFlujoTool }) {
  const i18n = useI18n();
  const { t } = i18n;
  const { given, whole } = toolRequestOf(call, t);
  const app = call.app && appNameInWords(call.app, t, call.baseName);
  const { title, lines, said } = flujoQuestionOf(own, given, asks, i18n);
  return (
    <Decide
      matter={matter}
      title={title}
      why={whyItAsks(t, asks, app) || undefined}
      yes={t('chat.card.yes')}
      no={t('chat.card.no')}
      always={asks.always && whatAlwaysMeans(t, asks.always, app)}
    >
      {lines.map(line => <p key={line} className={styles.small}>{line}</p>)}
      {said && <div className={styles.result} tabIndex={0}><RichText text={said} /></div>}
      <div>
        <LineCard id={`request:${matter.id}`} mark={<Mark icon={ArticleOutlined} />} words={t('models.test.showDetails')}>
          <p className={styles.small}>{toolWithApp(call, t)}</p>
          {whole && <pre className={styles.code} tabIndex={0}>{whole}</pre>}
        </LineCard>
      </div>
    </Decide>
  );
}

/** The agent wants to do something it may not do without the person. */
export function ApprovalCard({ matter }: { matter: Matter }) {
  const { t } = useI18n();
  const call = (matter.options ?? { tool: matter.text }) as MatterOptions['approval'];
  if (call.tool === SEND_KEYS) return <SendKeysCard matter={matter} {...JSON.parse(call.arguments!) as SendKeysQuestion} />;
  if (call.asks?.own) return <FlujoCard matter={matter} call={call} asks={call.asks} own={call.asks.own} />;
  const request = toolRequestOf(call, t);
  const app = call.app && appNameInWords(call.app, t, call.baseName);
  const helper = call.asks?.helper;
  const asks = call.asks && helper
    ? { ...call.asks, tool: helper, always: call.asks.always && { ...call.asks.always, tool: helper } } : call.asks;
  return (
    <Decide
      matter={matter}
      title={t(request.key, request.values)}
      why={asks && whyItAsks(t, asks, app)}
      yes={t('chat.card.allow')}
      no={t('chat.card.dontAllow')}
      always={asks?.always && whatAlwaysMeans(t, asks.always, app)}
    >
      {request.by && <p className={styles.small}>{request.by}</p>}
      {request.whole && <RequestView id={matter.id} request={request} />}
    </Decide>
  );
}

/** A step of an agent waits for a yes or a no to its result. */
export function TaskApprovalCard({ matter }: { matter: Matter }) {
  const { t } = useI18n();
  const { candidate, digest, expiresAt, goesOnAfterNo } = matter.options as MatterOptions['task'];
  return (
    <Decide
      matter={matter}
      title={matter.title || matter.text}
      why={matter.title ? matter.text : undefined}
      yes={t('chat.approval.approve')}
      no={t('chat.approval.reject')}
      askWhy={t('chat.card.whatElse')}
      withoutWords={goesOnAfterNo ? undefined : t('chat.card.emptyEndsWork')}
      digest={digest}
    >
      <Deadline at={expiresAt} />
      {candidate && <div className={styles.result} tabIndex={0}><RichText text={candidate} /></div>}
    </Decide>
  );
}
