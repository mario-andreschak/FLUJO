"use client";

import React, { useEffect } from 'react';
import { Box, Typography } from '@mui/material';
import { Question } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useShownWorkspaceName, useWorkspaceNames } from '@/frontend/hooks/useWorkspaceNames';
import { useWorkspaces } from '@/frontend/hooks/useWorkspaces';
import type { BackupPreview } from '@/shared/types/backup';
import { RESTORE_PARTS } from './BackupParts';
import { useBackups } from './useBackups';

/** What is in the file, where it comes from, where it goes, and what it does to what is there. */
function InTheFile({ preview: { madeAt, from, isOfAnother, parts } }: { preview: BackupPreview }) {
  const { t, formatDate, formatNumber } = useI18n();
  const { workspaces, selected } = useWorkspaces();
  const into = useWorkspaceNames(workspaces)(selected);
  const shown = useShownWorkspaceName();
  const date = madeAt === undefined ? undefined : formatDate(madeAt, { dateStyle: 'medium', timeStyle: 'short' });
  const workspace = from && shown(from.title ?? from.name);
  return (
    <>
      {[
        workspace && date && t('settings.backup.look.from', { workspace, date }),
        t(isOfAnother ? 'settings.backup.look.intoAnother' : 'settings.backup.look.into', { workspace: into }),
      ].filter(Boolean).join(' ')}
      <Box component="span" sx={{ display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', columnGap: 2, rowGap: 0.5, my: 2 }}>
        {parts.map(({ selection, inFile, replaced }) => {
          const part = RESTORE_PARTS.find(({ key }) => key === selection);
          const isCounted = selection !== 'settings' && selection !== 'encryptionKey';
          return (
            <React.Fragment key={selection}>
              <span>{part ? t(part.label) : selection}</span>
              <Typography component="span" color="textSecondary">
                {[
                  isCounted && formatNumber(inFile),
                  replaced > 0 && (isCounted ? t('settings.backup.look.replaced', { count: formatNumber(replaced) }) : t('settings.backup.look.replacesYours')),
                ].filter(Boolean).join(' · ')}
              </Typography>
            </React.Fragment>
          );
        })}
      </Box>
      {t('settings.backup.look.stays')}
    </>
  );
}

/** Asks before a restore changes anything. `id` is the restore the person wants to see. */
export default function RestoreQuestion({ id, onClose }: { id: string | undefined; onClose: () => void }) {
  const { t } = useI18n();
  const { backups, ask } = useBackups('restore');
  const waiting = backups.find((backup) => backup.id === id && backup.state === 'review');
  const isNothingToAsk = waiting?.preview?.parts.length === 0;
  const goOn = () => {
    onClose();
    if (waiting) void ask('POST', waiting, { confirmed: true });
  };
  useEffect(() => {
    if (isNothingToAsk && waiting) void ask('POST', waiting, { confirmed: true });
  }, [ask, isNothingToAsk, waiting]);

  return (
    <Question
      open={waiting !== undefined && !isNothingToAsk}
      title={t('settings.backup.confirmTitle')}
      description={waiting?.preview && <InTheFile preview={waiting.preview} />}
      actionLabel={t('settings.backup.restoreAction')}
      safeLabel={t('common.cancel')}
      onAction={goOn}
      onClose={() => {
        onClose();
        if (waiting) void ask('DELETE', waiting);
      }}
    />
  );
}
