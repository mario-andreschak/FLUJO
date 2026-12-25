'use client';

import { useState, type ReactNode } from 'react';
import { whatAlwaysMeans, whyItAsks } from '@/frontend/components/approvals/words';
import { Field, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Matter, MatterOptions } from '@/shared/types/chatPage';
import { TalkText } from '../TalkText';
import { AskCard } from './Card';
import { useMatter, useTyped } from './matterCards';
import { toolRequestOf } from './request';
import { RequestView } from './RequestView';
import styles from './Cards.module.css';

interface DecideProps {
  matter: Matter;
  title: string;
  why?: string;
  yes: string;
  no: string;
  digest?: string;
  children?: ReactNode;
}

/** Yes, always yes, or no. Where the server takes a word to the AI with the no, the card asks for it. */
function Decide({ matter, title, why, yes, no, digest, children }: DecideProps) {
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
          label={t('chat.card.wordToTheAi')}
          help={t('chat.card.wordIsOptional')}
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
    </AskCard>
  );
}

/** The agent wants to do something it may not do without the person. */
export function ApprovalCard({ matter }: { matter: Matter }) {
  const { t } = useI18n();
  const call = (matter.options ?? { tool: matter.text }) as MatterOptions['approval'];
  const request = toolRequestOf(call);
  const { asks, app } = call;
  return (
    <Decide
      matter={matter}
      title={t(request.key, request.values)}
      why={asks && whyItAsks(t, asks, app)}
      yes={t('chat.card.allow')}
      no={t('chat.card.dontAllow')}
    >
      {request.by && <p className={styles.small}>{request.by}</p>}
      {request.whole && <RequestView id={matter.id} request={request} />}
      {asks?.always && <p className={styles.small}>{whatAlwaysMeans(t, asks.always, app)}</p>}
    </Decide>
  );
}

/** A step of an agent waits for a yes or a no to its result. */
export function TaskApprovalCard({ matter }: { matter: Matter }) {
  const { t } = useI18n();
  const { candidate, digest } = matter.options as MatterOptions['task'];
  return (
    <Decide
      matter={matter}
      title={matter.title || matter.text}
      why={matter.title ? matter.text : undefined}
      yes={t('chat.approval.approve')}
      no={t('chat.approval.reject')}
      digest={digest}
    >
      {candidate && <div className={styles.result} tabIndex={0}><TalkText text={candidate} /></div>}
    </Decide>
  );
}
