"use client";

import React from 'react';
import { Stack, Typography } from '@mui/material';
import WhenRead from '@/frontend/components/shared/WhenRead';
import { MainButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useNewsWords, whatHappensToWork } from './NewVersionLine';
import { useVersionNews, type KnownNews } from './useVersionNews';

/** What was chosen counts after a new start. FLUJO does that by itself where whatever started it can start it again. */
export function StartAgain({ why }: { why: string }) {
  const { t, tp } = useI18n();
  const { reading, ...doings } = useVersionNews();
  return (
    <WhenRead from={reading} usually={null}>
      {(news) => (
        <Stack spacing={2} sx={{ alignItems: 'flex-start' }}>
          <Starting news={news} {...doings} />
          {!news.renewal && (
            <>
              <Typography>{[why, news.canStartAgain ? whatHappensToWork(news, { t, tp }) : t('phone.open.restartByHand')].filter(Boolean).join(' ')}</Typography>
              {news.canStartAgain && (
                <MainButton disabled={doings.doing !== undefined} onClick={() => void doings.act('startAgain')}>{t('phone.open.restartNow')}</MainButton>
              )}
            </>
          )}
        </Stack>
      )}
    </WhenRead>
  );
}

function Starting({ news, isAway, notDone }: KnownNews) {
  const { t } = useI18n();
  const words = useNewsWords({ news, isAway });
  if (notDone) return <Typography role="alert" color="error">{t('newVersion.notAnswering')}</Typography>;
  return news.renewal ? <Typography role="status">{words}</Typography> : null;
}
