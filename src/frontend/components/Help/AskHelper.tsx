"use client";

import React, { useState } from 'react';
import { Box, TextField, Typography } from '@mui/material';
import { useRouter } from 'next/navigation';
import { v4 as uuidv4 } from 'uuid';
import { createChatPageApi } from '@/frontend/chat/api';
import { MainButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { DEFAULT_FLUJO_AGENT_ID } from '@/shared/flujoAgent';

/** A question for FLUJO's own helper. The answer comes in a chat, where it can be talked about further. */
export default function AskHelper() {
  const { t } = useI18n();
  const router = useRouter();
  const [question, setQuestion] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [hasFailed, setHasFailed] = useState(false);

  const ask = async () => {
    const text = question.trim();
    if (!text || isSending) return;
    setIsSending(true);
    setHasFailed(false);
    const chat = uuidv4();
    try {
      await createChatPageApi().sendMessage(chat, {
        clientId: uuidv4(),
        text,
        files: [],
        when: 'now',
        setup: { answerer: { kind: 'agent', id: DEFAULT_FLUJO_AGENT_ID, name: 'FLUJO' }, apps: [], level: 'matters' },
      });
      router.push(`/chat?conversation=${encodeURIComponent(chat)}`);
    } catch {
      setIsSending(false);
      setHasFailed(true);
    }
  };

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
