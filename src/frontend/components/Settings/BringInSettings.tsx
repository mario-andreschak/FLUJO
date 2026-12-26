"use client";

import React, { useState } from 'react';
import { BringInSheet } from '@/frontend/components/BringIn/BringInSheet';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';

export default function BringInSettings() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <>
      <QuietButton changes onClick={() => setOpen(true)} sx={{ ml: -1.5 }}>{t('bringIn.choose')}</QuietButton>
      <BringInSheet open={open} onClose={() => setOpen(false)} />
    </>
  );
}
