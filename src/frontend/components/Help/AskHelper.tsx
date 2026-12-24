"use client";

import React, { useRef, useState } from 'react';
import { Box, TextField, Typography } from '@mui/material';
import { useRouter } from 'next/navigation';
import { v4 as uuidv4 } from 'uuid';
import { useChatModels } from '@/frontend/components/Chat/hooks/useChatModels';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatService } from '@/frontend/services/chat';
import { DEFAULT_FLUJO_AGENT_ID } from '@/shared/flujoAgent';

const TITLE_LENGTH = 60;

/** Returns once FLUJO has the question. The answer goes on without this page. */
async function startAnswer(conversationId: string, text: string): Promise<void> {
  const response = await fetch('/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'flow-FLUJO',
      stream: true,
      messages: [{ id: uuidv4(), role: 'user', content: text }],
      metadata: { flujo: 'true', conversationId, appendMessages: 'true' },
    }),
  });
  if (!response.ok) throw new Error(`The question was not taken (${response.status})`);
  await response.body?.cancel();
}

/** A question for FLUJO's own helper. The answer comes in a chat, where it can be talked about further. */
export default function AskHelper() {
  const { t } = useI18n();
  const router = useRouter();
  const [question, setQuestion] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [hasFailed, setHasFailed] = useState(false);
  const { selectable, loading, failed } = useChatModels('');
  const needsAi = !loading && !failed && selectable.length === 0;
  const emptyChat = useRef<string>(undefined);

  const ask = async () => {
    const text = question.trim();
    if (!text || isSending) return;
    setIsSending(true);
    setHasFailed(false);
    const chat = emptyChat.current ?? uuidv4();
    const now = Date.now();
    try {
      if (!emptyChat.current) {
        await chatService.createConversation({ id: chat, title: text.slice(0, TITLE_LENGTH), flowId: DEFAULT_FLUJO_AGENT_ID, createdAt: now, updatedAt: now });
        emptyChat.current = chat;
      }
      await startAnswer(chat, text);
      router.push(`/chat?conversation=${encodeURIComponent(chat)}`);
    } catch {
      setIsSending(false);
      setHasFailed(true);
    }
  };

  if (needsAi) {
    return (
      <>
        <Typography>{t('help.ask.needsAi')}</Typography>
        <QuietButton href="/models?add=1" sx={{ ml: -1.5, mt: 0.5 }}>{t('help.guide.aiAction')}</QuietButton>
      </>
    );
  }

  return (
    <Box
      component="form"
      onSubmit={(event) => {
        event.preventDefault();
        void ask();
      }}
      sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: 1 }}
    >
      <TextField
        multiline
        maxRows={8}
        value={question}
        onChange={({ target }) => setQuestion(target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          void ask();
        }}
        placeholder={t('help.ask.example')}
        slotProps={{ htmlInput: { 'aria-label': t('help.ask.title') } }}
        sx={{ flex: '1 1 260px', minWidth: 0 }}
      />
      <MainButton type="submit" disabled={!question.trim() || isSending}>{t('help.ask.send')}</MainButton>
      {hasFailed && <Typography role="alert" color="error" sx={{ flexBasis: '100%' }}>{t('help.ask.failed')}</Typography>}
    </Box>
  );
}
