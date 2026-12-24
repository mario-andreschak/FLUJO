'use client';

import React, { useState } from 'react';
import { Button, Stack, TextField } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { UltrateamAction } from '@/shared/types/ultrateam';

/** Changes the team; false when it did not work (the team view then says why). */
export type Act = (action: UltrateamAction) => Promise<boolean>;

/** Writes to the team's lead, about one task of the board when `taskId` is given. */
export const LeadMessage: React.FC<{ act: Act; busy: boolean; taskId?: string }> = ({ act, busy, taskId }) => {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const [sent, setSent] = useState(false);
  const send = async () => {
    if (await act({ action: 'message', text: text.trim(), ...(taskId ? { taskId } : {}) })) { setText(''); setSent(true); }
  };
  return (
    <Stack direction={taskId ? 'column' : 'row'} spacing={taskId ? 0 : 1} sx={{ alignItems: taskId ? 'flex-end' : 'flex-start', mt: taskId ? 2 : 1 }}>
      <TextField size="small" fullWidth multiline maxRows={4} label={t(taskId ? 'ultrateam.task.tellLead' : 'ultrateam.view.messageLead')} value={text}
        onChange={(event) => { setText(event.target.value); setSent(false); }} helperText={sent ? t('ultrateam.view.sent') : ' '} />
      <Button variant="outlined" disabled={busy || !text.trim()} onClick={() => { void send(); }} sx={{ mt: 0.25, flexShrink: 0 }}>{t('ultrateam.view.send')}</Button>
    </Stack>
  );
};
