'use client';

import React, { useMemo } from 'react';
import { Box, Button, Paper, Stack, Typography } from '@mui/material';
import KeyOutlinedIcon from '@mui/icons-material/KeyOutlined';
import { secretWords } from '@/frontend/components/Fleet/secretWords';
import type { SendKeysQuestion } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';

interface SendKeysCardProps {
  toolCallId: string;
  argumentsJson: string;
  onApprove?: (toolCallId: string) => void;
  onReject?: (toolCallId: string) => void;
}

/** An agent wants to send keys to another machine (#1917): which machine and every key, answered like any approval. */
export default function SendKeysCard({ toolCallId, argumentsJson, onApprove, onReject }: SendKeysCardProps) {
  const { t } = useI18n();
  const { machine, keys } = useMemo(() => JSON.parse(argumentsJson) as SendKeysQuestion, [argumentsJson]);
  const titleId = `send-keys-${toolCallId}`;
  return (
    <Paper variant="outlined" role="region" aria-labelledby={titleId} sx={{ p: 2, mt: 2, borderRadius: 2 }}>
      <Typography id={titleId} variant="subtitle1" sx={{ display: 'flex', alignItems: 'center', gap: 1, fontWeight: 600 }}>
        <KeyOutlinedIcon fontSize="small" aria-hidden />
        {t('chat.sendKeys.title', { machine })}
      </Typography>
      <Typography variant="body2" color="text.secondary" role="status" sx={{ mt: 1 }}>{t('chat.sendKeys.help', { machine })}</Typography>
      <Box component="ul" sx={{ pl: 3, my: 1, overflowWrap: 'anywhere' }}>
        {keys.map(({ of, key }, index) => <Typography key={index} component="li" variant="body2">{of}: {secretWords(key, t)}</Typography>)}
      </Box>
      <Stack direction="row" spacing={1} sx={{ mt: 1.5, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
        <Button size="small" variant="outlined" color="error" onClick={() => onReject?.(toolCallId)} disabled={!onReject}>
          {t('chat.sendKeys.no')}
        </Button>
        <Button size="small" variant="contained" onClick={() => onApprove?.(toolCallId)} disabled={!onApprove}>
          {t('chat.sendKeys.yes')}
        </Button>
      </Stack>
    </Paper>
  );
}
