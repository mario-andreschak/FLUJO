"use client";

import React, { useRef, useState } from 'react';
import { Box, Typography } from '@mui/material';
import { useRouter } from 'next/navigation';
import { v4 as uuidv4 } from 'uuid';
import { createChatPageApi } from '@/frontend/chat/api';
import { useSetupServices } from '@/frontend/chat/setup/services';
import { useChatModels } from '@/frontend/components/Chat/hooks/useChatModels';
import { Field, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { chatAddress } from '@/frontend/utils/chatAddresses';
import { request } from '@/frontend/utils/request';
import { DEFAULT_FLUJO_AGENT_ID } from '@/shared/flujoAgent';
import type { OneAnswerer } from '@/shared/types/chatPage';

const ITS_AGENT = '/api/flow/built-in';
const HELPER: OneAnswerer = { kind: 'agent', id: DEFAULT_FLUJO_AGENT_ID, name: 'FLUJO' };
const api = createChatPageApi();

/** A question for FLUJO's own helper. The answer comes in a chat, where it can be talked about further. */
export default function AskHelper() {
  const { t } = useI18n();
  const router = useRouter();
  const [question, setQuestion] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [hasFailed, setHasFailed] = useState(false);
  const { selectable, loading, failed } = useChatModels('');
  const needsAi = !loading && !failed && selectable.length === 0;
  const { newChat } = useSetupServices();
  const tried = useRef<{ text: string; chat: string; clientId: string }>(undefined);
  const agent = useReading<{ isDeleted: boolean }>(ITS_AGENT, undefined, ['agents']);
  const isDeleted = agent.value?.isDeleted === true;

  const ask = async () => {
    const text = question.trim();
    if (!text || isSending) return;
    setIsSending(true);
    setHasFailed(false);
    if (tried.current?.text !== text) tried.current = { text, chat: uuidv4(), clientId: uuidv4() };
    const { chat, clientId } = tried.current;
    try {
      if (isDeleted) agent.show(await request(ITS_AGENT, 'POST'));
      const { level } = await newChat({ answerer: HELPER, folder: undefined });
      await api.sendMessage(chat, { clientId, text, when: 'now', setup: { answerer: HELPER, apps: [], level }, isTrial: true });
      router.push(chatAddress(chat));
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
      <Field
        isLabelHidden
        label={t('help.ask.title')}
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
        sx={{ flex: '1 1 260px', minWidth: 0 }}
      />
      <MainButton type="submit" disabled={!question.trim() || isSending}>{t(isDeleted ? 'help.ask.bringBack' : 'help.ask.send')}</MainButton>
      {isDeleted && <Typography color="textSecondary" sx={{ flexBasis: '100%' }}>{t('help.ask.deleted')}</Typography>}
      {hasFailed && <Typography role="alert" color="error" sx={{ flexBasis: '100%' }}>{t('help.ask.failed')}</Typography>}
    </Box>
  );
}
