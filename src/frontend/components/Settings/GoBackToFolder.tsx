"use client";

import React, { useState } from 'react';
import { Typography } from '@mui/material';
import { useWorkWords } from '@/frontend/components/NewVersion/useWorkWords';
import { Question, QuietButton, Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { reasonOf } from '@/frontend/utils/request';
import type { DataFolderNews } from '@/shared/types/dataFolder';
import type { useDataFolder } from './useDataFolder';

type Act = ReturnType<typeof useDataFolder>['act'];

/** FLUJO starts again with the folder before, which is still as it was left. */
export default function GoBackToFolder({ news: { folder, before }, act }: { news: DataFolderNews; act: Act }) {
  const { t } = useI18n();
  const work = useWorkWords(true);
  const [asks, setAsks] = useState(false);
  const [isUnderWay, setIsUnderWay] = useState(false);
  const [failure, setFailure] = useState<unknown>();
  if (!before) return null;

  const goBack = async () => {
    setIsUnderWay(true);
    setFailure(undefined);
    await act({ folder: before.folder, how: 'there' }).catch(setFailure);
    setIsUnderWay(false);
    setAsks(false);
  };

  return (
    <>
      <QuietButton size="small" onClick={() => setAsks(true)}>{t('dataFolder.goBack')}</QuietButton>
      {failure !== undefined && <Typography component="div" role="alert" color="error" sx={{ width: '100%', pl: 1.5 }}><Reason>{reasonOf(failure)}</Reason></Typography>}
      <Question
        open={asks}
        title={t('dataFolder.goBack.title')}
        description={[t('dataFolder.goBack.means', { before: before.folder, folder }), work].filter(Boolean).join(' ')}
        actionLabel={t('dataFolder.goBack')}
        safeLabel={t('common.cancel')}
        isUnderWay={isUnderWay}
        onAction={() => void goBack()}
        onClose={() => setAsks(false)}
      />
    </>
  );
}
