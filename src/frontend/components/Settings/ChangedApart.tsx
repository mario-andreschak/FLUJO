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
import type { BroughtBackFiles, FileAsBefore, FileChange, FileChanges } from '@/shared/types/earlierFiles';

/** What one press took back is one row, and comes again with one press. */
function rowsOf({ files, asBefore }: FileChanges): Array<FileChange | FileAsBefore> {
  const undone = new Map(asBefore.filter(({ back }) => back !== undefined).map(file => [file.back, file]));
  return [...files, ...undone.values()].sort((left, right) => right.at - left.at);
}

/** Files that programs outside FLUJO changed with its apps. No chat shows them, so they come back from here. */
export default function ChangedApart() {
  const { t, formatDate } = useI18n();
  const reading = useReading<FileChanges>('/api/snapshots?apart');
  const [isWorking, setIsWorking] = useState(false);
  const [notes, setNotes] = useState<string[]>([]);
  const [failure, setFailure] = useState<string>();
  if (!(reading.value && rowsOf(reading.value).length) && !reading.failure && notes.length === 0 && failure === undefined) return null;

  const change = async (wanted: { bringBack: [string] } | { redo: number }) => {
    setIsWorking(true);
    setNotes([]);
    setFailure(undefined);
    try {
      const { files } = await request<BroughtBackFiles>('/api/snapshots', 'PATCH', wanted);
      setNotes(backWords(files, t));
      await reading.readAgain();
    } catch (error) {
      setFailure(reasonOf(error));
    } finally {
      setIsWorking(false);
    }
  };
  return (
    <Box sx={{ mt: 2 }}>
      <Typography component="h3" variant="subtitle1">{t('settings.fileStates.apart')}</Typography>
      <Typography variant="body2" color="textSecondary">{t('settings.fileStates.apartHelp')}</Typography>
      {notes.map(note => <Alert key={note} severity="info" sx={{ mt: 1 }}>{note}</Alert>)}
      {failure !== undefined && <Alert severity="error" sx={{ mt: 1 }}><Reason says={t('chat.details.notDone')}>{failure}</Reason></Alert>}
      <WhenRead from={reading} usually={null}>
        {changes => (
          <LongList items={rowsOf(changes)} itemKey={({ path }) => path} label={t('settings.fileStates.apart')}>
            {file => {
              const isUndone = !('kind' in file);
              const words = isUndone ? t('files.takenBack') : file.kind !== 'changed' && t(`files.${file.kind}`);
              const action = t(isUndone ? 'ui.redo' : 'ui.undo');
              return (
                <ItemRow
                  primary={file.shown}
                  secondary={[words, formatDate(file.at, { dateStyle: 'short', timeStyle: 'short' })].filter(Boolean).join(' · ')}
                  state={isUndone ? undefined : <Counts of={file} />}
                  trailing={(isUndone || file.canComeBack) && (
                    <QuietButton
                      size="small"
                      changes
                      aria-label={`${action}: ${file.shown}`}
                      disabled={isWorking}
                      onClick={() => void change(isUndone ? { redo: file.back! } : { bringBack: [file.path] })}
                    >
                      {action}
                    </QuietButton>
                  )}
                />
              );
            }}
          </LongList>
        )}
      </WhenRead>
    </Box>
  );
}
