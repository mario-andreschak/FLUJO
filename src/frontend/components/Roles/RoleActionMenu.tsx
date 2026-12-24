'use client';

import { MouseEvent, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { MoreVertRounded } from '@mui/icons-material';
import { Alert, IconButton, Menu, MenuItem, Snackbar } from '@mui/material';
import type { PublicRole } from '@/shared/types/enduringAgent';
import type { TrashEntry } from '@/shared/types/trash';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { RolesApiError, rolesService } from '@/frontend/services/roles';

export default function RoleActionMenu({
  role,
  onChanged,
  onDeleted,
}: {
  role: PublicRole;
  onChanged: (role: PublicRole) => void;
  onDeleted: (entry: TrashEntry) => void;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  const execute = async (task: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setAnchor(null);
    setPending(true);
    setError(null);
    try {
      await task();
    } catch (caught) {
      setError(caught instanceof RolesApiError ? caught.message : t('roles.saveFailed'));
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  };

  const duplicate = () => execute(async () => {
    const copy = await rolesService.duplicate(role.id);
    router.push(`/roles/${encodeURIComponent(copy.id)}`);
  });

  const remove = () => execute(async () => onDeleted(await rolesService.remove(role.id)));

  return (
    <>
      <IconButton aria-label={t('roles.actions')} onClick={(event: MouseEvent<HTMLElement>) => setAnchor(event.currentTarget)}>
        <MoreVertRounded />
      </IconButton>
      <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
        <MenuItem disabled={pending} onClick={() => void duplicate()}>{t('roles.duplicate')}</MenuItem>
        {role.archived
          ? <MenuItem disabled={pending} onClick={() => void execute(async () => onChanged(await rolesService.restore(role.id)))}>{t('roles.restore')}</MenuItem>
          : <MenuItem disabled={pending} onClick={() => void execute(async () => onChanged(await rolesService.archive(role.id)))}>{t('roles.archive')}</MenuItem>}
        <MenuItem disabled={pending} onClick={() => void remove()}>{t('roles.delete')}</MenuItem>
      </Menu>
      <Snackbar open={Boolean(error)} autoHideDuration={6000} onClose={() => setError(null)}>
        <Alert severity="error" onClose={() => setError(null)}>{error}</Alert>
      </Snackbar>
    </>
  );
}
