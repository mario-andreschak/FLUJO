'use client';

import { useCallback, useLayoutEffect, useRef, type Ref } from 'react';
import { TextField } from '@mui/material';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { agentHref } from '@/frontend/components/AgentWithMemory/agentPlace';
import { chatGoalStateText } from '@/frontend/components/Chat/chatGoalText';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatService } from '@/frontend/services/chat';
import type { ChatGoal } from '@/shared/types/chatGoal';
import { useChatStore } from '../../store/react';
import { Buttons, Quiet, Section, Trouble, Waiting } from '../pieces';
import { useDetails } from '../place';
import { useDoing } from '../useDoing';
import { isNotForThisChat, useChangesOf, useServerCopy, type ServerCopy } from '../useServerCopy';

function GoalText({ ref, text, isBusy, onChange, onSave, onCancel }: {
  ref: Ref<HTMLTextAreaElement>;
  text: string;
  isBusy: boolean;
  onChange: (text: string) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  return (
    <form onSubmit={event => { event.preventDefault(); onSave(); }}>
      <TextField
        inputRef={ref}
        fullWidth
        multiline
        size="small"
        label={t('chat.details.goal.what')}
        value={text}
        onChange={event => onChange(event.target.value)}
        sx={{ my: 1 }}
      />
      <Buttons>
        <MainButton type="submit" size="small" disabled={isBusy || !text.trim()}>{t('chat.details.goal.save')}</MainButton>
        <QuietButton size="small" onClick={onCancel}>{t('common.cancel')}</QuietButton>
      </Buttons>
    </form>
  );
}

export function useGoal(chatId: string): ServerCopy<ChatGoal | null> {
  const read = useCallback(() => chatService.getChatGoal(chatId), [chatId]);
  return useServerCopy(read, useChangesOf(chatId, 'goal'));
}

/** What the agent works towards, and everything the person can do about it. */
export function Goal({ chatId, copy }: { chatId: string; copy: ServerCopy<ChatGoal | null> }) {
  const { t } = useI18n();
  const { goalText, writeGoal } = useDetails();
  const { isBusy, problem, start } = useDoing();
  const field = useRef<HTMLTextAreaElement>(null);
  const change = useRef<HTMLButtonElement>(null);
  const isWriting = goalText !== undefined;
  const wasWriting = useRef(isWriting);
  /** The field and the button take each other's place, and the keyboard stays with them. */
  useLayoutEffect(() => {
    if (isWriting !== wasWriting.current) (isWriting ? field : change).current?.focus();
    wasWriting.current = isWriting;
  }, [isWriting]);
  const goal = copy.value;
  const answerer = useChatStore(state => state.chats.get(chatId)?.setup?.answerer);
  const act = async (work: () => Promise<unknown>) => {
    const isDone = await start(work);
    copy.reload();
    return isDone;
  };
  const save = async (text: string) => {
    if (await act(() => chatService.setChatGoal(chatId, text))) writeGoal(undefined);
  };
  const goalsOfAgent = answerer?.kind === 'memory' && answerer.id && (
    <>
      <Quiet>{t('chat.details.goal.ofAgent')}</Quiet>
      <QuietButton size="small" href={agentHref(answerer.id, { tab: 'tasks' })}>{t('chat.details.goal.openAgent')}</QuietButton>
    </>
  );
  if (goalsOfAgent && !goal) {
    return <Section title={t('chat.details.goal.title')} section="goal">{goalsOfAgent}</Section>;
  }
  if (!goal && isNotForThisChat(copy)) {
    return (
      <Section title={t('chat.details.goal.title')} section="goal">
        <Quiet>{t('chat.details.goal.notHere')}</Quiet>
      </Section>
    );
  }
  return (
    <Section title={t('chat.details.goal.title')} section="goal">
      <Waiting copy={copy} />
      {goal && !isWriting && (
        <>
          <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{goal.text}</p>
          <Quiet>
            {chatGoalStateText(goal, t)}
            {goal.pause?.detail && `: ${goal.pause.detail}`}
          </Quiet>
          {goal.lastNote && <Quiet>{t('chat.goal.lastNote', { note: goal.lastNote })}</Quiet>}
        </>
      )}
      {isWriting ? (
        <GoalText
          ref={field}
          text={goalText}
          isBusy={isBusy}
          onChange={writeGoal}
          onSave={() => void save(goalText.trim())}
          onCancel={() => writeGoal(undefined)}
        />
      ) : goal !== undefined && (
        <Buttons>
          {goal?.state === 'active' && (
            <QuietButton size="small" disabled={isBusy} onClick={() => void act(() => chatService.updateChatGoal(chatId, 'pause'))}>
              {t('chat.details.pause')}
            </QuietButton>
          )}
          {goal?.state === 'paused' && (
            <QuietButton size="small" disabled={isBusy} onClick={() => void act(() => chatService.updateChatGoal(chatId, 'resume'))}>
              {t('chat.details.goOn')}
            </QuietButton>
          )}
          <QuietButton ref={change} size="small" disabled={isBusy} onClick={() => writeGoal(goal?.text ?? '')}>
            {t(goal ? 'chat.details.goal.change' : 'chat.details.goal.set')}
          </QuietButton>
          {goal && (
            <QuietButton size="small" disabled={isBusy} onClick={() => void act(() => chatService.clearChatGoal(chatId))}>
              {t('chat.details.goal.remove')}
            </QuietButton>
          )}
        </Buttons>
      )}
      {problem && <Trouble says={t('chat.details.notDone')} detail={problem} />}
      {goalsOfAgent}
    </Section>
  );
}
