'use client';

import { useState, type ReactNode } from 'react';
import { Field, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Matter, MatterOptions } from '@/shared/types/chatPage';
import { TalkText } from '../TalkText';
import { AskCard } from './Card';
import { useKept } from './keep';
import { useMatter } from './matterCards';
import { toolRequestOf } from './request';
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

/** Yes, always yes, or no with a word to the AI. */
function Decide({ matter, title, why, yes, no, digest, children }: DecideProps) {
  const { t } = useI18n();
  const { from, problem, answer, offers } = useMatter(matter);
  const [reason, setReason] = useKept<string | null>(matter.id, () => null);
  const [saysNo, setSaysNo] = useState(reason !== null);
  if (saysNo) {
    return (
      <AskCard
        key="no"
        from={from}
        title={title}
        problem={problem}
        onSubmit={() => answer({ action: 'reject', ...(reason?.trim() ? { reason: reason.trim() } : {}) })}
        buttons={(
          <>
            <MainButton type="submit">{no}</MainButton>
            <QuietButton onClick={() => setSaysNo(false)}>{t('ui.back')}</QuietButton>
          </>
        )}
      >
        {children}
        <Field
          autoFocus
          label={t('chat.card.wordToTheAi')}
          help={t('chat.card.wordIsOptional')}
          value={reason ?? ''}
          onChange={event => setReason(event.target.value)}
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
          <QuietButton onClick={() => setSaysNo(true)}>{no}</QuietButton>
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
  const { tool, arguments: args } = (matter.options ?? { tool: matter.text }) as MatterOptions['approval'];
  const { key, values, whole } = toolRequestOf(tool, args);
  return (
    <Decide matter={matter} title={t(key, values)} why={matter.why} yes={t('chat.card.allow')} no={t('chat.card.dontAllow')}>
      {whole && <pre className={styles.code}>{whole}</pre>}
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
      {candidate && <div className={styles.result}><TalkText text={candidate} /></div>}
    </Decide>
  );
}
