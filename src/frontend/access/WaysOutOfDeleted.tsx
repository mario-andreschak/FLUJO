"use client";

import { Box, Typography } from '@mui/material';
import { BringItBack } from '@/frontend/components/trash/Gone';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useWorkspaceNames } from '@/frontend/hooks/useWorkspaceNames';
import { knownWorkspaces } from '@/frontend/utils/knownWorkspaces';
import type { GoneWorkspace } from '@/shared/types/gone';

/** In a window whose workspace was deleted: back with it, or on in the workspace `next`. */
export default function WaysOutOfDeleted({ gone, next, onBack, onLeave }: {
  gone: GoneWorkspace;
  next: string | null;
  onBack: () => unknown;
  onLeave: () => void;
}) {
  const { t, formatDate } = useI18n();
  const nameOf = useWorkspaceNames(knownWorkspaces.get());
  const isKept = gone.trashId !== undefined && gone.keptUntil !== undefined;
  const Leave = isKept ? QuietButton : MainButton;
  return (
    <>
      {isKept && <Typography>{t('gone.keptUntil', { date: formatDate(gone.keptUntil!, { month: 'long', day: 'numeric' }) })}</Typography>}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
        <BringItBack gone={gone} isMain onBack={onBack} />
        {next && <Leave onClick={onLeave}>{t('shell.workspaceNotFound.open', { name: nameOf(next) })}</Leave>}
      </Box>
    </>
  );
}
