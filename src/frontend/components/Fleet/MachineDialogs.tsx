'use client';

import React, { useId, useState } from 'react';
import {
  Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, FormControlLabel, Radio, RadioGroup,
  Stack, TextField, Typography,
} from '@mui/material';
import type { FleetMachineSize, FleetMachineView, FleetPowerMode, FleetProvider } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { isRepeatClick } from '@/frontend/utils/repeatClick';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { sameSize, type SizeChoice } from './cloudSteps';
import FleetProblemAlert from './FleetProblemAlert';
import { formatCost, formatSize } from './fleetText';
import { useMachinesInfo } from './useMachinesInfo';

const SIZE_LABELS: Record<string, TranslationKey> = { small: 'fleet.size.small', medium: 'fleet.size.medium', large: 'fleet.size.large', gpu: 'fleet.size.withGpu' };

export function SizeOptions({ sizes, value, onChange, name }: { sizes: SizeChoice[]; value: FleetMachineSize | null; onChange: (size: FleetMachineSize) => void; name: string }) {
  const { t, formatNumber } = useI18n();
  const money = (amount: number) => formatNumber(amount, { style: 'currency', currency: 'USD', maximumFractionDigits: amount < 1 ? 3 : 2 });
  return (
    <RadioGroup
      aria-label={name}
      value={sizes.findIndex((preset) => value && sameSize(preset.size, value))}
      onChange={(event) => onChange(sizes[Number(event.target.value)].size)}
      sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(auto-fill, minmax(190px, 1fr))' }, gap: 1 }}
    >
      {sizes.map((preset, index) => {
        const selected = Boolean(value && sameSize(preset.size, value));
        const label = SIZE_LABELS[preset.id] ? t(SIZE_LABELS[preset.id]) : preset.id;
        return (
          <Box
            key={preset.id}
            sx={{
              border: '1.5px solid',
              borderColor: selected ? 'primary.main' : 'divider',
              borderRadius: 2.5,
              px: 1.25,
              py: 1,
              bgcolor: selected ? 'action.selected' : 'transparent',
              transition: 'all 150ms ease',
            }}
          >
            <FormControlLabel
              value={index}
              control={<Radio size="small" />}
              sx={{ m: 0, alignItems: 'flex-start', width: '100%' }}
              label={(
                <Box sx={{ pt: 0.6 }}>
                  <Typography variant="body2" sx={{ fontWeight: 750 }}>
                    {label}
                    {preset.id === 'medium' && <Box component="span" sx={{ ml: 0.75, color: 'primary.main', fontSize: '0.72rem', fontWeight: 750 }}>{t('fleet.size.recommended')}</Box>}
                  </Typography>
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>{formatSize(preset.size, t)}</Typography>
                  {preset.providerType && !formatSize(preset.size, t).includes(preset.providerType) && <Typography variant="caption" color="text.secondary" sx={{ display: 'block', fontFamily: 'var(--font-geist-mono, monospace)', fontSize: '0.68rem' }}>{preset.providerType}</Typography>}
                  {formatCost(preset.cost, t, money).map((line) => (
                    <Typography key={line} variant="caption" sx={{ display: 'block', color: 'success.main', fontWeight: 650 }}>{line}</Typography>
                  ))}
                </Box>
              )}
            />
          </Box>
        );
      })}
    </RadioGroup>
  );
}

const MIN_IDLE_MINUTES = 1;
const MAX_IDLE_MINUTES = 1440;

/** The minutes a person typed, when they are a usable number; empty or out-of-range text waits until the field is left. */
export function typedIdleMinutes(text: string): number | null {
  if (!/^\d+$/.test(text.trim())) return null;
  const minutes = Number(text);
  return minutes >= MIN_IDLE_MINUTES && minutes <= MAX_IDLE_MINUTES ? minutes : null;
}

export function clampIdleMinutes(text: string, fallback: number): number {
  const minutes = Math.round(Number(text));
  if (!text.trim() || !Number.isFinite(minutes)) return fallback;
  return Math.max(MIN_IDLE_MINUTES, Math.min(MAX_IDLE_MINUTES, minutes));
}

/** What each power mode means at each provider, including what changes while this computer is off. */
export const POWER_HELP: Record<FleetProvider, Record<FleetPowerMode, TranslationKey>> = {
  docker: { 'sleep-when-idle': 'fleet.power.help.sleep.docker', 'always-on': 'fleet.power.help.always.docker' },
  modal: { 'sleep-when-idle': 'fleet.power.help.sleep.modal', 'always-on': 'fleet.power.help.always.modal' },
  runpod: { 'sleep-when-idle': 'fleet.power.help.sleep.runpod', 'always-on': 'fleet.power.help.always.paid' },
  fly: { 'sleep-when-idle': 'fleet.power.help.sleep.fly', 'always-on': 'fleet.power.help.always.paid' },
};

export interface PowerOptionsProps {
  provider: FleetProvider;
  power: FleetPowerMode;
  idleMinutes: number;
  onChange: (power: FleetPowerMode, idleMinutes: number) => void;
}

export function PowerOptions({ provider, power, idleMinutes, onChange }: PowerOptionsProps) {
  const { t } = useI18n();
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <Stack spacing={1}>
      <RadioGroup aria-label={t('fleet.power.title')} value={power} onChange={(event) => onChange(event.target.value === 'always-on' ? 'always-on' : 'sleep-when-idle', idleMinutes)}>
        <FormControlLabel
          value="sleep-when-idle"
          control={<Radio size="small" />}
          label={<Box><Typography variant="body2" sx={{ fontWeight: 650 }}>{t('fleet.power.sleepWhenIdle')}</Typography><Typography variant="caption" color="text.secondary">{t(POWER_HELP[provider]['sleep-when-idle'])}</Typography></Box>}
          sx={{ alignItems: 'flex-start', '& .MuiRadio-root': { mt: -0.5 } }}
        />
        <FormControlLabel
          value="always-on"
          control={<Radio size="small" />}
          label={<Box><Typography variant="body2" sx={{ fontWeight: 650 }}>{t('fleet.power.alwaysOn')}</Typography><Typography variant="caption" color="text.secondary">{t(POWER_HELP[provider]['always-on'])}</Typography></Box>}
          sx={{ alignItems: 'flex-start', mt: 1, '& .MuiRadio-root': { mt: -0.5 } }}
        />
      </RadioGroup>
      {power === 'sleep-when-idle' && (
        <TextField
          type="number"
          size="small"
          label={t('fleet.power.idleMinutes')}
          value={typed ?? String(idleMinutes)}
          onChange={(event) => {
            setTyped(event.target.value);
            const minutes = typedIdleMinutes(event.target.value);
            if (minutes !== null) onChange(power, minutes);
          }}
          onBlur={() => {
            if (typed === null) return;
            onChange(power, clampIdleMinutes(typed, idleMinutes));
            setTyped(null);
          }}
          slotProps={{ htmlInput: { min: MIN_IDLE_MINUTES, max: MAX_IDLE_MINUTES } }}
          sx={{ maxWidth: 220 }}
        />
      )}
    </Stack>
  );
}

export interface ResizeDialogProps {
  machine: FleetMachineView | null;
  busy: boolean;
  onClose: () => void;
  onResize: (size: FleetMachineSize) => void;
}

export function ResizeDialog({ machine, busy, onClose, onResize }: ResizeDialogProps) {
  const { t } = useI18n();
  const machines = useMachinesInfo(Boolean(machine?.managed));
  const current = machine?.managed?.size ?? null;
  const [size, setSize] = useState<FleetMachineSize | null>(null);
  const chosen = size ?? current;
  const sizes = machine?.managed ? machines.info?.sizes[machine.managed.provider] ?? [] : [];
  return (
    <Dialog open={Boolean(machine)} onClose={busy ? undefined : onClose} fullWidth maxWidth="sm" aria-labelledby="fleet-resize-title">
      <DialogTitle id="fleet-resize-title" sx={{ fontWeight: 750 }}>{machine ? t('fleet.resize.title', { name: machine.name }) : ''}</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          <DialogContentText>{t('fleet.resize.intro')}</DialogContentText>
          {current && <Typography variant="body2"><b>{t('fleet.resize.now')}</b> {formatSize(current, t)}</Typography>}
          {machines.loading && <CircularProgress size={20} aria-label={t('fleet.common.loading')} />}
          {!machines.loading && sizes.length > 0 && <SizeOptions sizes={sizes} value={chosen} onChange={setSize} name={t('fleet.resize.sizes')} />}
          {!machines.loading && sizes.length === 0 && <Typography variant="body2" color="text.secondary">{t('fleet.resize.noOffers')}</Typography>}
          {machines.problem && <FleetProblemAlert problem={machines.problem} dense onRetry={machines.reload} />}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3 }}>
        <Button onClick={onClose} disabled={busy}>{t('fleet.common.cancel')}</Button>
        <Button
          variant="contained"
          disabled={busy || !chosen || Boolean(current && chosen && sameSize(current, chosen))}
          onClick={() => chosen && onResize(chosen)}
          startIcon={busy ? <CircularProgress size={16} color="inherit" /> : undefined}
        >
          {t('fleet.resize.confirm')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export interface PowerDialogProps {
  machine: FleetMachineView | null;
  busy: boolean;
  onClose: () => void;
  onSave: (power: FleetPowerMode, idleMinutes: number) => void;
}

export function PowerDialog({ machine, busy, onClose, onSave }: PowerDialogProps) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<{ power: FleetPowerMode; idleMinutes: number } | null>(null);
  const power = draft?.power ?? machine?.managed?.power ?? 'sleep-when-idle';
  const idleMinutes = draft?.idleMinutes ?? machine?.managed?.idleMinutes ?? 15;
  const close = () => { setDraft(null); onClose(); };
  return (
    <Dialog open={Boolean(machine)} onClose={busy ? undefined : close} fullWidth maxWidth="xs" aria-labelledby="fleet-power-title">
      <DialogTitle id="fleet-power-title" sx={{ fontWeight: 750 }}>{machine ? t('fleet.power.dialogTitle', { name: machine.name }) : ''}</DialogTitle>
      <DialogContent dividers>
        {machine?.managed && (
          <PowerOptions
            provider={machine.managed.provider}
            power={power}
            idleMinutes={idleMinutes}
            onChange={(nextPower, nextMinutes) => setDraft({ power: nextPower, idleMinutes: nextMinutes })}
          />
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3 }}>
        <Button onClick={close} disabled={busy}>{t('fleet.common.cancel')}</Button>
        <Button variant="contained" disabled={busy} onClick={() => { onSave(power, idleMinutes); setDraft(null); }} startIcon={busy ? <CircularProgress size={16} color="inherit" /> : undefined}>
          {t('fleet.common.save')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

const DELETE_WHAT: Record<string, TranslationKey> = {
  docker: 'fleet.delete.whatDocker',
  modal: 'fleet.delete.whatModal',
  runpod: 'fleet.delete.whatRunpod',
  fly: 'fleet.delete.whatFly',
};

export interface ConfirmMachineDialogProps {
  machine: FleetMachineView | null;
  mode: 'unlink' | 'delete';
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/** Asks before unlinking or deleting, naming the machine and what goes away. "Cancel" has the focus. */
export function ConfirmMachineDialog({ machine, mode, busy, onCancel, onConfirm }: ConfirmMachineDialogProps) {
  const { t } = useI18n();
  const titleId = useId();
  const name = machine?.name ?? '';
  const provider = machine?.managed?.provider;
  const deletes: TranslationKey[] = mode === 'delete'
    ? [provider ? DELETE_WHAT[provider] : 'fleet.delete.whatMachine', 'fleet.delete.whatData', 'fleet.delete.whatLink']
    : [];
  return (
    <Dialog open={Boolean(machine)} onClose={busy ? undefined : onCancel} maxWidth="xs" fullWidth aria-labelledby={titleId}>
      <DialogTitle id={titleId} sx={{ fontWeight: 750 }}>
        {mode === 'delete' ? t('fleet.delete.title', { name }) : t('fleet.unlink.title', { name })}
      </DialogTitle>
      <DialogContent>
        {mode === 'unlink' && <DialogContentText>{t('fleet.unlink.body')}</DialogContentText>}
        {mode === 'delete' && (
          <Stack spacing={1}>
            <DialogContentText>{t('fleet.delete.body')}</DialogContentText>
            <Box component="ul" sx={{ m: 0, pl: 2.5, color: 'text.primary' }}>
              {deletes.map((key) => <li key={key}><Typography variant="body2">{t(key)}</Typography></li>)}
            </Box>
            <Typography variant="body2" color="error.main" sx={{ fontWeight: 650 }}>{t('fleet.delete.final')}</Typography>
          </Stack>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onCancel} autoFocus disabled={busy}>{t('fleet.common.cancel')}</Button>
        <Button
          color="error"
          variant="contained"
          disabled={busy}
          onClick={(event) => { if (!isRepeatClick(event)) onConfirm(); }}
          startIcon={busy ? <CircularProgress size={16} color="inherit" /> : undefined}
        >
          {mode === 'delete' ? t('fleet.delete.confirm', { name }) : t('fleet.unlink.confirm')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export interface UpdateMachineDialogProps {
  machine: FleetMachineView | null;
  version: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/** Asks before a machine this FLUJO made restarts on this FLUJO's own version. */
export function UpdateMachineDialog({ machine, version, busy, onCancel, onConfirm }: UpdateMachineDialogProps) {
  const { t } = useI18n();
  const titleId = useId();
  const name = machine?.name ?? '';
  return (
    <Dialog open={Boolean(machine)} onClose={busy ? undefined : onCancel} maxWidth="xs" fullWidth aria-labelledby={titleId}>
      <DialogTitle id={titleId} sx={{ fontWeight: 750 }}>{t('fleet.update.title', { name, version })}</DialogTitle>
      <DialogContent>
        <Stack spacing={1}>
          <DialogContentText>{t('fleet.update.body', { name, from: machine?.flujoVersion ?? '', version })}</DialogContentText>
          <DialogContentText>{t('fleet.update.restarts')}</DialogContentText>
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onCancel} autoFocus disabled={busy}>{t('fleet.common.cancel')}</Button>
        <Button
          variant="contained"
          disabled={busy}
          onClick={(event) => { if (!isRepeatClick(event)) onConfirm(); }}
          startIcon={busy ? <CircularProgress size={16} color="inherit" /> : undefined}
        >
          {t('fleet.update.confirm')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
