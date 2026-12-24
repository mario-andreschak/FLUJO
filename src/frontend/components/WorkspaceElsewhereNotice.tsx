'use client';

import { useSyncExternalStore } from 'react';
import { Alert, Box, Button, Snackbar, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useWorkspaces } from '@/frontend/hooks/useWorkspaces';
import { distinctWorkspaceNames } from '@/utils/shared/distinctNames';
import {
  dismissWorkspaceSwitchedElsewhere,
  followWorkspaceSwitchedElsewhere,
  getSelectedWorkspace,
  getWorkspaceSwitchedElsewhere,
  onWorkspaceSwitchedElsewhere,
} from '@/frontend/utils/workspaceSelection';

/**
 * Another tab switched workspace. This tab keeps working where it is, so
 * nothing typed here is lost, and the person decides when to follow (#1552).
 */
export default function WorkspaceElsewhereNotice() {
  const next = useSyncExternalStore(onWorkspaceSwitchedElsewhere, getWorkspaceSwitchedElsewhere, () => null);

  return next ? <ElsewhereNotice next={next} /> : null;
}

function ElsewhereNotice({ next }: { next: string }) {
  const { t } = useI18n();
  const names = distinctWorkspaceNames(useWorkspaces().workspaces);
  const shownName = (workspace: string) => names.get(workspace) ?? workspace;
  // Under the top bar, so it never covers the message box at the bottom.
  const belowAppBar = 'calc(var(--app-bar-height, 72px) + 8px)';
  return (
    <Snackbar
      open
      anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
      sx={{ maxWidth: 720, top: { xs: belowAppBar, sm: belowAppBar } }}
    >
      <Alert severity="info" variant="filled" sx={{ width: '100%' }}>
        <Typography variant="body2">
          {t('shell.workspaceElsewhere.body', { current: shownName(getSelectedWorkspace()), next: shownName(next) })}
        </Typography>
        <Box sx={{ display: 'flex', gap: 1, mt: 1, flexWrap: 'wrap' }}>
          <Button color="inherit" size="small" variant="outlined" onClick={followWorkspaceSwitchedElsewhere}>
            {t('shell.workspaceElsewhere.switch')}
          </Button>
          <Button color="inherit" size="small" onClick={dismissWorkspaceSwitchedElsewhere}>
            {t('shell.workspaceElsewhere.stay')}
          </Button>
        </Box>
      </Alert>
    </Snackbar>
  );
}
