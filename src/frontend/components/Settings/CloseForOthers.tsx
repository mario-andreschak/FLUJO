"use client";

import React, { useState } from 'react';
import { Box, Typography } from '@mui/material';
import { whatHappensToWork } from '@/frontend/components/NewVersion/NewVersionLine';
import { StartAgain } from '@/frontend/components/NewVersion/StartAgain';
import { useVersionNews } from '@/frontend/components/NewVersion/useVersionNews';
import { Question, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useRefusalWords } from '@/frontend/hooks/useRefusalWords';
import { request } from '@/frontend/utils/request';
import type { NetworkExposure } from '@/shared/types/storage';

/** What a new start does to the chats at work, for a question that leads to one. */
export function useWorkWords(isStarting: boolean): string {
  const words = useI18n();
  const { value: news } = useVersionNews().reading;
  return isStarting && news?.canStartAgain ? whatHappensToWork(news, words) : '';
}

/** The way back from opening FLUJO for the devices at home, in one step: also a sign-in that only one person has goes then. */
export default function CloseForOthers({ exposure: { active, chosen, isOnlyPerson }, readAgain }: {
  exposure: NetworkExposure;
  readAgain: () => Promise<void>;
}) {
  const { t } = useI18n();
  const wordsOf = useRefusalWords();
  const work = useWorkWords(active !== 'localhost');
  const [asks, setAsks] = useState(false);
  const [isUnderWay, setIsUnderWay] = useState(false);
  const [failure, setFailure] = useState<unknown>();
  if (chosen === 'localhost') return active === 'localhost' ? null : <StartAgain why={t('phone.close.restart')} />;

  const close = async () => {
    setIsUnderWay(true);
    setFailure(undefined);
    try {
      if (isOnlyPerson) {
        const { mode } = await request<{ mode: 'on' | 'off' }>('/api/accounts/mode', 'POST', { enabled: false });
        if (mode === 'off') return window.location.reload();
      } else await request('/api/network-exposure', 'PATCH', { chosen: 'localhost', startAgain: true });
      await readAgain();
    } catch (cause) {
      setFailure(cause);
    }
    setAsks(false);
    setIsUnderWay(false);
  };

  return (
    <Box>
      <QuietButton onClick={() => setAsks(true)} sx={{ ml: -1.5 }}>{t('phone.close')}</QuietButton>
      {failure !== undefined && <Typography role="alert" color="error">{wordsOf(failure)}</Typography>}
      <Question
        open={asks}
        title={t('phone.close.title')}
        description={[
          t('phone.close.means'), t(isOnlyPerson ? 'phone.close.signInGoes' : 'phone.close.signInStays'),
          active !== 'localhost' && t('phone.close.startsAgain'), work,
        ].filter(Boolean).join(' ')}
        actionLabel={t('phone.close.yes')}
        safeLabel={t('settings.users.cancel')}
        isUnderWay={isUnderWay}
        onAction={() => void close()}
        onClose={() => setAsks(false)}
      />
    </Box>
  );
}
