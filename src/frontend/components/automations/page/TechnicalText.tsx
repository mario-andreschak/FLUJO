'use client';

import { useState } from 'react';
import { Box } from '@mui/material';
import { Fold } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';

/** What a program said, for whoever wants to read it. */
export default function TechnicalText({ children }: { children: string }) {
  const { t } = useI18n();
  const [isOpen, setIsOpen] = useState(false);
  return (
    <Fold title={t('ui.details')} open={isOpen} onToggle={setIsOpen}>
      <Box component="pre" sx={{ m: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', color: 'text.secondary' }}>{children}</Box>
    </Fold>
  );
}
