'use client';

import { useState } from 'react';
import { QuietButton, Raw } from '@/frontend/components/ui';
import { fleetResultWords } from '@/frontend/components/Chat/fleetTexts';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { ownWords } from '@/frontend/i18n/ownWords';
import { copyText } from '@/frontend/utils/copyText';
import { appNameInWords } from '@/frontend/utils/shippedApps';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { WhatStepDid } from '@/frontend/components/WhatStepDid/WhatStepDid';
import { formatBytes } from '@/shared/chatAttachments/formats';
import { ownTextIn } from '@/shared/ownTexts';
import { storedResultIn } from '@/shared/utils/storedResult';
import { useChatActions } from '../store/react';
import { WorkButtons } from './cards/WorkButtons';
import { textOf } from './messageContent';
import { RunningOutput } from './RunningOutput';
import { FoldLine, useUnfold } from './Steps';
import type { TalkStep } from './types';
import styles from './ReadingColumn.module.css';

function isObject(text: string): boolean {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
}

/** The page of the apps, with this tool and what it got filled in: behind the `#`, which never reaches the server and may be long. */
function testerOf({ app, machine, toolName, arguments: args = '' }: TalkStep): string | undefined {
  if (!app || machine) return undefined;
  const query = new URLSearchParams({ server: app, tool: toolName });
  return withWorkspaceUrl(`/mcp?${query}#${new URLSearchParams({ args: isObject(args) ? args : '{}' })}`);
}

/** The AI got only the beginning and the end. An AI or an app finds the whole result at this address. */
function StoredResult({ bytes, address }: { bytes: number; address: string }) {
  const { t } = useI18n();
  const [isCopied, setCopied] = useState(false);
  return (
    <p className={styles.helperName}>
      {t('chat.step.did.stored', { size: formatBytes(bytes) })}
      {' '}
      <QuietButton size="small" title={address} onClick={() => void copyText(address).then(setCopied)}>
        <span aria-live="polite">{t(isCopied ? 'ui.copied' : 'chat.step.did.copyAddress')}</span>
      </QuietButton>
    </p>
  );
}

/** What a tool got and what it answered. */
export function StepResult({ step, chatId }: { step: TalkStep; chatId: string }) {
  const { t, formatNumber } = useI18n();
  const { stopStep } = useChatActions();
  const [isRawOpen, toggleRaw] = useUnfold([`raw:${step.id}`]);
  const { result, app, appShownAs = app, machine } = step;
  const shownApp = appShownAs && appNameInWords(appShownAs, t);
  const text = result ? textOf(result) : '';
  const answer = result?.toolFailed && ownTextIn(text)
    ? { content: undefined, note: ownWords(text, t) }
    : result && fleetResultWords(text, result.fleetText, t, formatNumber);
  const tester = testerOf(step);
  const stored = storedResultIn(text);
  return (
    <>
      {machine && <p className={styles.helperName}>{[shownApp, machine].filter(Boolean).join(' · ')}</p>}
      {step.state === 'working' && (
        <WorkButtons actions={[{ name: 'chat.talk.stopStep', run: () => stopStep(step.chat ?? chatId, step.id) }]} />
      )}
      <WhatStepDid step={step} result={answer?.content} failed={step.state === 'failed'} />
      {step.output && <RunningOutput text={step.output} />}
      {answer?.note && <p className={styles.helperName}>{answer.note}</p>}
      <div className={styles.more}>
        <FoldLine isOpen={isRawOpen} onToggle={toggleRaw}>{t(isRawOpen ? 'models.test.hideDetails' : 'models.test.showDetails')}</FoldLine>
        {tester && step.state !== 'working' && (
          <QuietButton size="small" href={tester}>{t('chat.talk.tryTool')}</QuietButton>
        )}
      </div>
      {isRawOpen && (
        <>
          <p className={styles.helperName}>{[step.toolName, app].filter(Boolean).join(' · ')}</p>
          {step.arguments && <Raw text={step.arguments} label={t('chat.details.steps.sent')} />}
          {answer?.content && <Raw text={answer.content} label={t('chat.details.steps.answer')} />}
          {stored && <StoredResult {...stored} />}
        </>
      )}
    </>
  );
}
