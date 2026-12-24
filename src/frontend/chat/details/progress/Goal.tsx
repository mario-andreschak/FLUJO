'use client';

import { useCallback, useState } from 'react';
import { TextField } from '@mui/material';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { chatGoalStateText } from '@/frontend/components/Chat/chatGoalText';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatService } from '@/frontend/services/chat';
import type { ChatGoal } from '@/shared/types/chatGoal';
import { Buttons, Quiet, Section, Trouble, Waiting } from '../pieces';
import { useDoing } from '../useDoing';
import { useChangesOf, useServerCopy, type ServerCopy } from '../useServerCopy';

function GoalText({ goal, isBusy, onSave, onCancel }: {
  goal: ChatGoal | null;
  isBusy: boolean;
  onSave: (text: string) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const [text, setText] = useState(goal?.text ?? '');
  return (
    <form onSubmit={event => { event.preventDefault(); onSave(text.trim()); }}>
      <TextField
        autoFocus
        fullWidth
        multiline
        size="small"
        label={t('chat.details.goal.what')}
        value={text}
        onChange={event => setText(event.target.value)}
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
  const [isWriting, setWriting] = useState(false);
  const { isBusy, problem, start } = useDoing();
  const goal = copy.value;
  const act = async (work: () => Promise<unknown>) => {
    if (await start(work)) setWriting(false);
    copy.reload();
  };
  return (
    <Section title={t('chat.details.goal.title')} section="goal">
      {!copy.refused && <Waiting copy={copy} />}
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
          goal={goal ?? null}
          isBusy={isBusy}
          onSave={text => void act(() => chatService.setChatGoal(chatId, text))}
          onCancel={() => setWriting(false)}
        />
      ) : copy.value !== undefined && (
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
          <QuietButton size="small" disabled={isBusy} onClick={() => setWriting(true)}>
            {t(goal ? 'chat.details.goal.change' : 'chat.details.goal.set')}
          </QuietButton>
          {goal && (
            <QuietButton size="small" disabled={isBusy} onClick={() => void act(() => chatService.clearChatGoal(chatId))}>
              {t('chat.details.goal.remove')}
            </QuietButton>
          )}
        </Buttons>
      )}
      {copy.refused && copy.status !== 404 && <Quiet>{t('chat.details.goal.notHere')}</Quiet>}
      {problem && <Trouble says={t('chat.details.notDone')} detail={problem} />}
    </Section>
  );
}
