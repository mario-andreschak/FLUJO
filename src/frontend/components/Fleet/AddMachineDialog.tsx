'use client';

import React, { useEffect, useState } from 'react';
import { Box, Dialog, DialogContent, DialogTitle, IconButton, Tab, Tabs, useMediaQuery, useTheme } from '@mui/material';
import AddLinkRounded from '@mui/icons-material/AddLinkRounded';
import CloseRounded from '@mui/icons-material/CloseRounded';
import CloudRounded from '@mui/icons-material/CloudRounded';
import ShareRounded from '@mui/icons-material/ShareRounded';
import type { FleetProviderAccountView } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import Celebration, { type JoinedMachine } from './Celebration';
import CloudPane from './CloudPane';
import InvitePane from './InvitePane';
import LinkPane from './LinkPane';
import type { FleetActionRunner } from './useFleetAction';
import type { FleetEventListener } from './useFleetOverview';

export type AddMachineMode = 'invite' | 'link' | 'cloud';

export interface AddMachineDialogProps {
  mode: AddMachineMode | null;
  accounts: FleetProviderAccountView[];
  actions: FleetActionRunner;
  subscribe: (listener: FleetEventListener) => () => void;
  machineName: (machineId: string) => string | null;
  onModeChange: (mode: AddMachineMode) => void;
  onClose: () => void;
  onAccountsChanged: () => void;
  onNotice: (text: string) => void;
  /** A machine joined (by any of the three ways); the page flies to it. */
  onJoined: (machineId: string) => void;
  /** Shows this FLUJO's own panel with how other FLUJOs reach it. */
  onOpenReach: () => void;
}

/** The three ways to add a machine: invite one to this FLUJO, link to another FLUJO, or start one in the cloud. */
export default function AddMachineDialog({
  mode, accounts, actions, subscribe, machineName, onModeChange, onClose, onAccountsChanged, onNotice, onJoined, onOpenReach,
}: AddMachineDialogProps) {
  const { t } = useI18n();
  const phone = useMediaQuery(useTheme().breakpoints.down('sm'));
  const [joined, setJoined] = useState<JoinedMachine | null>(null);
  const open = mode !== null;

  useEffect(() => {
    if (mode !== 'invite') return undefined;
    return subscribe((event) => {
      if (event.kind !== 'machine.linked' || !event.machineId) return;
      setJoined({ machineId: event.machineId, name: '' });
    });
  }, [mode, subscribe]);

  const shown = joined && { ...joined, name: machineName(joined.machineId) ?? (joined.name || t('fleet.link.anotherFlujo')) };

  const close = () => { setJoined(null); onClose(); };
  const see = () => {
    const id = joined?.machineId;
    setJoined(null);
    onClose();
    if (id) onJoined(id);
  };

  return (
    <Dialog
      open={open}
      onClose={actions.isPending('create') ? undefined : close}
      fullWidth
      maxWidth="md"
      fullScreen={phone}
      aria-labelledby="fleet-add-title"
      slotProps={{ paper: { sx: { borderRadius: phone ? 0 : 4, overflow: 'hidden' } } }}
    >
      <DialogTitle id="fleet-add-title" sx={{ fontWeight: 800, display: 'flex', alignItems: 'center', gap: 1, pb: 0.5 }}>
        <Box sx={{ flex: 1 }}>{t('fleet.add.title')}</Box>
        <IconButton aria-label={t('fleet.panel.close')} onClick={close} disabled={actions.isPending('create')}><CloseRounded /></IconButton>
      </DialogTitle>
      {!joined && (
        <Tabs
          value={mode ?? 'invite'}
          onChange={(_, next: AddMachineMode) => onModeChange(next)}
          variant={phone ? 'fullWidth' : 'standard'}
          aria-label={t('fleet.add.ways')}
          sx={{ px: { xs: 0, sm: 2 }, borderBottom: 1, borderColor: 'divider', '& .MuiTab-root': { textTransform: 'none', fontWeight: 700, minHeight: 56 } }}
        >
          <Tab value="invite" icon={<ShareRounded />} iconPosition="start" label={phone ? t('fleet.add.inviteShort') : t('fleet.add.invite')} disabled={actions.isPending('create')} />
          <Tab value="link" icon={<AddLinkRounded />} iconPosition="start" label={phone ? t('fleet.add.linkShort') : t('fleet.add.link')} disabled={actions.isPending('create')} />
          <Tab value="cloud" icon={<CloudRounded />} iconPosition="start" label={phone ? t('fleet.add.cloudShort') : t('fleet.add.cloud')} />
        </Tabs>
      )}
      <DialogContent sx={{ pt: '20px !important', pb: 3, minHeight: { sm: 420 } }}>
        {shown && <Celebration joined={shown} onSee={see} />}
        {!joined && mode === 'invite' && <InvitePane actions={actions} onNotice={onNotice} onOpenReach={() => { close(); onOpenReach(); }} />}
        {!joined && mode === 'link' && <LinkPane actions={actions} onLinked={setJoined} />}
        {!joined && mode === 'cloud' && (
          <CloudPane accounts={accounts} actions={actions} subscribe={subscribe} onAccountsChanged={onAccountsChanged} onLinked={setJoined} />
        )}
      </DialogContent>
    </Dialog>
  );
}
