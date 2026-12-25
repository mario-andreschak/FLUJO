"use client";

import React, { useState } from 'react';
import { Box, Typography } from '@mui/material';
import { copyText } from '@/frontend/components/shared/CopyLinkButton';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';

const COPIED_SHOWS_MS = 2_000;

/** What a person runs themselves to renew this installation. */
export function CopyCommand({ command }: { command: string }) {
  const { t } = useI18n();
  const [isCopied, setIsCopied] = useState(false);
  useTimeout(() => setIsCopied(false), isCopied ? COPIED_SHOWS_MS : null);
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, minWidth: 0 }}>
      <Typography variant="body2">{t('newVersion.byHand')}</Typography>
      <Typography variant="body2" component="code" sx={{ fontFamily: 'var(--font-geist-mono), monospace', overflowWrap: 'anywhere', minWidth: 0 }}>
        {command}
      </Typography>
      <QuietButton onClick={() => void copyText(command).then(setIsCopied)}>{t(isCopied ? 'newVersion.copied' : 'newVersion.copy')}</QuietButton>
    </Box>
  );
}
