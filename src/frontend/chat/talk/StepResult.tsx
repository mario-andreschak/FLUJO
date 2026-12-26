'use client';

import { QuietButton, Raw } from '@/frontend/components/ui';
import { fleetResultWords } from '@/frontend/components/Chat/fleetTexts';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { ownWords } from '@/frontend/i18n/ownWords';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { ownTextIn } from '@/shared/ownTexts';
import { useChatActions } from '../store/react';
import { WorkButtons } from './cards/WorkButtons';
import { textOf } from './messageContent';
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

/** What a tool got and what it answered. */
export function StepResult({ step, chatId }: { step: TalkStep; chatId: string }) {
  const { t, formatNumber } = useI18n();
  const { stopStep } = useChatActions();
  const { result, app, appShownAs = app, machine } = step;
  const text = result ? textOf(result) : '';
  const answer = result?.toolFailed && ownTextIn(text)
    ? { content: '', note: ownWords(text, t) }
    : result && fleetResultWords(text, result.fleetText, t, formatNumber);
  const tester = testerOf(step);
  return (
    <>
      <p className={styles.helperName}>{[step.toolName, appShownAs, machine].filter(Boolean).join(' · ')}</p>
      {step.state === 'working' && (
        <WorkButtons actions={[{ name: 'chat.talk.stopStep', run: () => stopStep(step.chat ?? chatId, step.id) }]} />
      )}
      {step.arguments && <Raw text={step.arguments} label={t('chat.details.steps.sent')} />}
      {answer?.content && <Raw text={answer.content} label={t('chat.details.steps.answer')} />}
      {answer?.note && <p className={styles.helperName}>{answer.note}</p>}
      {tester && step.state !== 'working' && (
        <QuietButton size="small" href={tester}>{t('chat.talk.tryTool')}</QuietButton>
      )}
    </>
  );
}
