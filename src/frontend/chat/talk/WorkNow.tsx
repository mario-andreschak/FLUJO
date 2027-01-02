'use client';

import { useState } from 'react';
import compact from 'lodash/compact';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';
import { useDuration } from '@/frontend/hooks/useDuration';
import { useNowSince } from '@/frontend/services/serverClock';
import { waitsWords } from '@/frontend/utils/workWords';
import type { ChatRun } from '@/shared/types/chatPage';
import { nameOfStep } from './speaker';
import { useTalk } from './talkContext';
import styles from './ReadingColumn.module.css';

const SECOND = 1000;
const LONG_SILENCE = 2 * 60 * SECOND;

/** Between two actions the AI thinks so shortly that the word would only flicker. */
function useLastsASecond(isSo: boolean): boolean {
  const [lasts, setLasts] = useState(isSo);
  if (!isSo && lasts) setLasts(false);
  useTimeout(() => setLasts(true), isSo && !lasts ? SECOND : null);
  return isSo && lasts;
}

/** How many helpers work, once there are some, and what became of the others. */
function useHelperWords({ steps }: ChatRun): string | undefined {
  const { t, tp, formatNumber } = useI18n();
  const count = (state: ChatRun['steps'][number]['state']) => steps.filter(step => step.helperChat && step.state === state).length;
  const working = count('working');
  const done = count('done');
  const failed = count('failed');
  if (!working) return undefined;
  return compact([
    tp('chat.talk.helpersWork', working),
    done > 0 && t('chat.talk.helpersDone', { count: formatNumber(done) }),
    failed > 0 && t('chat.talk.helpersFailed', { count: formatNumber(failed) }),
  ]).join(', ');
}

/** The one quiet line at the end of the talk while the agent works: what it does, when nothing above says it, which step it is, for how long, and what it used. */
export function WorkNow({ run, tokens = 0, isStopping, isWriting, isAtStep }: {
  run: ChatRun;
  tokens?: number;
  isStopping: boolean;
  /** The text above is being written. */
  isWriting: boolean;
  /** An action above goes on. */
  isAtStep: boolean;
}) {
  const i18n = useI18n();
  const { t, formatNumber } = i18n;
  const { onShowHelpers } = useTalk();
  const duration = useDuration();
  const now = useNowSince(run.startedAt);
  const silence = now - (run.heardAt ?? run.startedAt);
  const isThinking = useLastsASecond(!isWriting && !isAtStep);
  const helpers = useHelperWords(run);
  const waits = isStopping ? t('chat.talk.stopping') : waitsWords(run, i18n);
  const isSilent = silence >= LONG_SILENCE;
  const says = waits
    ?? helpers
    ?? (isSilent ? t(isAtStep ? 'chat.talk.waitsForAction' : 'chat.talk.nothingNew', { duration: duration(silence) }) : undefined)
    ?? (isThinking ? t('chat.talk.thinking') : undefined);
  const { at, answeredBy } = run;
  const names = at && answeredBy?.kind === 'agent' ? compact([nameOfStep(answeredBy, at.step), isThinking && at.ai]) : [];
  const took = now - run.startedAt;
  const facts = compact([
    took >= SECOND && duration(took),
    tokens > 0 && t('chat.details.cost.tokens', { count: formatNumber(tokens) }),
  ]);
  const behind = (texts: readonly string[], isFirst: boolean) => (isFirst ? texts : ['', ...texts]).join(' · ');
  return (
    <div role="listitem" className={`${styles.step} ${styles.workNow}`}>
      <span className={styles.mark} aria-hidden="true">{!isAtStep && <span className={styles.ring} />}</span>
      <div className={styles.nowSays}>
        {says && (says === helpers && onShowHelpers
          ? <button type="button" className={styles.sentence} onClick={onShowHelpers}>{says}</button>
          : <span className={says === waits ? undefined : styles.sentence}>{says}</span>)}
        {names.length > 0 && <span className={`${styles.sentence} ${styles.names}`}>{behind(names, !says)}</span>}
        {facts.length > 0 && <span className={styles.facts}>{behind(facts, !says && !names.length)}</span>}
      </div>
    </div>
  );
}
