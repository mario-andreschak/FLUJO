'use client';

import { useState } from 'react';
import { Box, Typography } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';
import { copyText } from '@/frontend/utils/copyText';

const COPIED_SHOWS_MS = 2_000;

/** A command or some lines of a file, with a button that copies them. */
export default function CopyBlock({ text }: { text: string }) {
  const { t } = useI18n();
  const [isCopied, setIsCopied] = useState(false);
  useTimeout(() => setIsCopied(false), isCopied ? COPIED_SHOWS_MS : null);
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, minWidth: 0 }}>
      <Typography variant="body2" component="code" sx={{ fontFamily: 'var(--font-geist-mono), monospace', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', minWidth: 0, my: 1, px: 1.5, py: 1, borderRadius: 1 }}>
        {text}
      </Typography>
      <QuietButton onClick={() => void copyText(text).then(setIsCopied)}>{t(isCopied ? 'newVersion.copied' : 'newVersion.copy')}</QuietButton>
    </Box>
  );
}
