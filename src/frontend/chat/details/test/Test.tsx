'use client';

import { useCallback, useState } from 'react';
import DebuggerCanvas from '@/frontend/components/Chat/DebuggerCanvas';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatService } from '@/frontend/services/chat';
import type { DebuggerStateView } from '@/shared/types/execution/debuggerState';
import { problemId } from '../../store';
import { useChatActions, useChatStore } from '../../store/react';
import { Buttons, Quiet, Section, Trouble, Waiting } from '../pieces';
import type { PartProps } from '../types';
import { useDoing } from '../useDoing';
import { useChangesOf, useServerCopy } from '../useServerCopy';
import { useStepEvents } from '../useStepEvents';
import styles from './Test.module.css';

/** Holds the work before a step, so that the person can look at everything and let it go on step by step. */
export default function Test({ chatId }: PartProps) {
  const { t } = useI18n();
  const { stopChat } = useChatActions();
  const isWorking = useChatStore(state => state.chats.get(chatId)?.run !== undefined);
  const notStopped = useChatStore(({ problems }) => problems.get(problemId('stop', chatId)));
  const { isBusy, problem, start } = useDoing();
  const read = useCallback(async () => {
    const { status, breakpoints, debugState } = await chatService.getDebugState(chatId);
    return { status, breakpoints, debugState: debugState as DebuggerStateView };
  }, [chatId]);
  const copy = useServerCopy(read, useChangesOf(chatId, 'debugger'));
  const events = useStepEvents(chatId);
  /** Where the work stood when it was let go on. The buttons wait until it is known where it stands now. */
  const [letGoFrom, setLetGoFrom] = useState<DebuggerStateView>();
  const act = (work: () => Promise<unknown>) => start(() => work().finally(copy.reload));
  const setBreakpoints = (breakpoints: string[]) => void act(() => chatService.setBreakpoints(chatId, breakpoints));
  const letGo = (work: () => Promise<unknown>) => {
    setLetGoFrom(copy.value?.debugState);
    void act(work).finally(() => setLetGoFrom(undefined));
  };

  if (!copy.value) return <Waiting copy={copy} />;
  const { status, breakpoints, debugState } = copy.value;
  const trouble = problem
    ? <Trouble says={t('chat.details.notDone')} detail={problem} />
    : notStopped && <Trouble says={t(notStopped.key)} detail={notStopped.detail} />;

  if (letGoFrom || status === 'paused_debug') {
    return (
      <div className={styles.paused}>
        {trouble}
        <DebuggerCanvas
          debugState={letGoFrom ?? debugState}
          executionEvents={events}
          conversationId={chatId}
          isLoading={isBusy || letGoFrom !== undefined}
          breakpoints={breakpoints}
          onToggleBreakpoint={nodeId => setBreakpoints(
            breakpoints.includes(nodeId) ? breakpoints.filter(id => id !== nodeId) : [...breakpoints, nodeId])}
          onSetBreakpoints={setBreakpoints}
          onStep={() => letGo(() => chatService.debugStep(chatId))}
          onContinue={() => letGo(() => chatService.debugContinue(chatId))}
          onCancel={() => void act(() => stopChat(chatId))}
        />
      </div>
    );
  }
  const isAsked = debugState.debugPauseRequested === true || breakpoints.length > 0;
  return (
    <Section title={t('chat.details.test.title')}>
      <Waiting copy={copy} />
      <Quiet>{t(!isAsked ? 'chat.details.test.what' : isWorking ? 'chat.details.test.comes' : 'chat.details.test.comesNext')}</Quiet>
      <Buttons>
        {isAsked
          ? (
              <QuietButton size="small" disabled={isBusy} onClick={() => void act(() => chatService.detachDebugger(chatId))}>
                {t('chat.details.test.dont')}
              </QuietButton>
            )
          : (
              <MainButton size="small" disabled={isBusy} onClick={() => void act(() => chatService.attachDebugger(chatId))}>
                {t(isWorking ? 'chat.details.test.pause' : 'chat.details.test.pauseNext')}
              </MainButton>
            )}
      </Buttons>
      {trouble}
    </Section>
  );
}
