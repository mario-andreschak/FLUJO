"use client";

import React, { useState } from 'react';
import { Alert, Box, Typography } from '@mui/material';
import { backWords } from '@/frontend/components/ChangedFiles/backWords';
import { Counts } from '@/frontend/components/ChangedFiles/Counts';
import { ItemRow, LongList, QuietButton, Reason } from '@/frontend/components/ui';
import WhenRead from '@/frontend/components/shared/WhenRead';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { reasonOf, request } from '@/frontend/utils/request';
import type { BroughtBackFiles, FileChanges } from '@/shared/types/earlierFiles';

/** Files that programs outside FLUJO changed with its apps. No chat shows them, so they come back from here. */
export default function ChangedApart() {
  const { t, formatDate } = useI18n();
  const reading = useReading<FileChanges>('/api/snapshots?apart');
  const [working, setWorking] = useState<string>();
  const [notes, setNotes] = useState<string[]>([]);
  const [failure, setFailure] = useState<string>();
  const isEmpty = !reading.value?.files.length;
  if (isEmpty && !reading.failure && notes.length === 0 && failure === undefined) return null;

  const bringBack = async (path: string) => {
    setWorking(path);
    setNotes([]);
    setFailure(undefined);
    try {
      const { files } = await request<BroughtBackFiles>('/api/snapshots', 'PATCH', { bringBack: [path] });
      setNotes(backWords(files, t));
      await reading.readAgain();
    } catch (error) {
      setFailure(reasonOf(error));
    } finally {
      setWorking(undefined);
    }
  };
  return (
    <Box sx={{ mt: 2 }}>
      <Typography component="h3" variant="subtitle1">{t('settings.fileStates.apart')}</Typography>
      <Typography variant="body2" color="textSecondary">{t('settings.fileStates.apartHelp')}</Typography>
      {notes.map(note => <Alert key={note} severity="info" sx={{ mt: 1 }}>{note}</Alert>)}
      {failure !== undefined && <Alert severity="error" sx={{ mt: 1 }}><Reason says={t('chat.details.notDone')}>{failure}</Reason></Alert>}
      <WhenRead from={reading} usually={null}>
        {({ files }) => (
          <LongList items={files} itemKey={({ path }) => path} label={t('settings.fileStates.apart')}>
            {file => (
              <ItemRow
                primary={file.shown}
                secondary={[file.kind !== 'changed' && t(`files.${file.kind}`), formatDate(file.at, { dateStyle: 'short', timeStyle: 'short' })].filter(Boolean).join(' · ')}
                state={<Counts of={file} />}
                trailing={file.canComeBack && (
                  <QuietButton
                    size="small"
                    changes
                    aria-label={`${t('ui.undo')}: ${file.shown}`}
                    disabled={working !== undefined}
                    onClick={() => void bringBack(file.path)}
                  >
                    {t('ui.undo')}
                  </QuietButton>
                )}
              />
            )}
          </LongList>
        )}
      </WhenRead>
    </Box>
  );
}
