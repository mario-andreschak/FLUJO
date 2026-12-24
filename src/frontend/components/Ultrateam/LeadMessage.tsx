'use client';

import { useState } from 'react';
import { Box, Stack } from '@mui/material';
import { Field, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Act } from './useTeam';

/** Writes to the team's lead, about one task of the board when `taskId` is given. */
export function LeadMessage({ act, busy, taskId, text, onText }: { act: Act; busy: boolean; taskId?: string; text: string; onText: (text: string) => void }) {
  const { t } = useI18n();
  const [isSent, setIsSent] = useState(false);
  const send = async () => {
    if (!await act({ action: 'message', text: text.trim(), ...(taskId ? { taskId } : {}) })) return;
    onText('');
    setIsSent(true);
  };
  return (
    <Stack component="form" spacing={0.5} onSubmit={(event) => { event.preventDefault(); void send(); }}>
      <Field
        size="small"
        multiline
        maxRows={4}
        label={t(taskId ? 'ultrateam.task.tellLead' : 'ultrateam.view.messageLead')}
        value={text}
        onChange={(event) => { onText(event.target.value); setIsSent(false); }}
      />
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
        <Box role="status" sx={{ typography: 'body2', color: 'text.secondary' }}>{isSent && t('ultrateam.view.sent')}</Box>
        <QuietButton type="submit" size="small" disabled={busy || !text.trim()}>{t('ultrateam.view.send')}</QuietButton>
      </Stack>
    </Stack>
  );
}
