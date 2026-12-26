"use client";

import React, { useState } from 'react';
import { Alert, Box, Typography } from '@mui/material';
import { backWords } from '@/frontend/components/ChangedFiles/backWords';
import { Counts } from '@/frontend/components/ChangedFiles/Counts';
import { ItemRow, LongList, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { useRefusalWords } from '@/frontend/hooks/useRefusalWords';
import { request } from '@/frontend/utils/request';
import type { BroughtBackFiles, FileChanges } from '@/shared/types/earlierFiles';

/** Files that programs outside FLUJO changed with its apps. No chat shows them, so they come back from here. */
export default function ChangedApart() {
  const { t, formatDate } = useI18n();
  const { value, readAgain } = useReading<FileChanges>('/api/snapshots?apart');
  const wordsOf = useRefusalWords();
  const [working, setWorking] = useState<string>();
  const [notes, setNotes] = useState<string[]>([]);
  if (!value || (value.files.length === 0 && notes.length === 0)) return null;

  const bringBack = async (path: string) => {
    setWorking(path);
    try {
      const { files } = await request<BroughtBackFiles>('/api/snapshots', 'PATCH', { bringBack: [path] });
      setNotes(backWords(files, t));
      await readAgain();
    } catch (error) {
      setNotes([wordsOf(error, t('chat.details.notDone'))]);
    } finally {
      setWorking(undefined);
    }
  };
  return (
    <Box sx={{ mt: 2 }}>
      <Typography component="h3" variant="subtitle1">{t('settings.fileStates.apart')}</Typography>
      <Typography variant="body2" color="textSecondary">{t('settings.fileStates.apartHelp')}</Typography>
      {notes.map(note => <Alert key={note} severity="info" sx={{ mt: 1 }}>{note}</Alert>)}
      <LongList items={value.files} itemKey={({ path }) => path} label={t('settings.fileStates.apart')}>
        {file => (
          <ItemRow
            primary={file.shown}
            secondary={[file.kind !== 'changed' && t(`files.${file.kind}`), formatDate(file.at, { dateStyle: 'short', timeStyle: 'short' })].filter(Boolean).join(' · ')}
            state={<Counts of={file} />}
            trailing={file.canComeBack && (
              <QuietButton size="small" changes disabled={working !== undefined} onClick={() => void bringBack(file.path)}>{t('ui.undo')}</QuietButton>
            )}
          />
        )}
      </LongList>
    </Box>
  );
}
