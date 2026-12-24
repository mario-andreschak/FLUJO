'use client';

import { CircularProgress, Typography } from '@mui/material';
import OpenInNewRounded from '@mui/icons-material/OpenInNewRounded';
import { ItemRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FleetMachineView } from '@/shared/types/fleet';
import type { MachineActions } from './useMachineActions';

export interface ThereRowProps {
  machine: FleetMachineView;
  actions: MachineActions;
  name: string;
  about?: string;
  /** A short word at the end of the row. */
  note?: string;
  /** The page that shows it on its machine. */
  path?: string;
}

/** Something a machine has: it opens where it is, for another machine in a new window. */
export default function ThereRow({ machine, actions, name, about, note, path }: ThereRowProps) {
  const { t } = useI18n();
  const canOpen = path !== undefined && (machine.isThis || machine.controls.open.available);
  const opens = canOpen && !machine.isThis;
  return (
    <ItemRow
      primary={name}
      secondary={about}
      state={note && <Typography component="span" variant="body2" color="textSecondary">{note}</Typography>}
      trailing={opens && (actions.isOpening(path)
        ? <CircularProgress size={16} aria-label={t('machines.opening')} />
        : <OpenInNewRounded fontSize="small" titleAccess={t('machines.opensThere', { machine: machine.name })} sx={{ color: 'text.secondary' }} />)}
      href={canOpen && machine.isThis ? path : undefined}
      onSelect={opens ? () => { void actions.open(path); } : undefined}
    />
  );
}
