'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { Alert, Box } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useWorkspaceNames } from '@/frontend/hooks/useWorkspaceNames';
import { useWorkspaces } from '@/frontend/hooks/useWorkspaces';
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
  const { workspaces, refresh } = useWorkspaces();
  const nameOf = useWorkspaceNames(workspaces);
  useEffect(() => { void refresh(); }, [refresh, next]);
  return (
    <Alert severity="info" sx={{ borderRadius: 0 }}>
      {t('shell.workspaceElsewhere.body', { current: nameOf(getSelectedWorkspace()), next: nameOf(next) })}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', ml: -1.5 }}>
        <QuietButton size="small" onClick={followWorkspaceSwitchedElsewhere}>
          {t('shell.workspaceElsewhere.switch')}
        </QuietButton>
        <QuietButton size="small" onClick={dismissWorkspaceSwitchedElsewhere}>
          {t('shell.workspaceElsewhere.stay')}
        </QuietButton>
      </Box>
    </Alert>
  );
}
