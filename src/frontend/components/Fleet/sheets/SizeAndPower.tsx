'use client';

import { useState } from 'react';
import { RadioGroup, Stack, Typography } from '@mui/material';
import Spinner from '@/frontend/components/shared/Spinner';
import { Field, MainButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { FleetMachineSize, FleetMachineView, FleetPowerMode, FleetProvider } from '@/shared/types/fleet';
import { sameSize, type SizeChoice } from '../cloudSteps';
import FleetProblemAlert from '../FleetProblemAlert';
import { formatCost, formatSize } from '../fleetText';
import type { MachineActions } from '../page/useMachineActions';
import { useMachinesInfo } from '../useMachinesInfo';
import { MAX_IDLE_MINUTES, MIN_IDLE_MINUTES, POWER_HELP, clampIdleMinutes, typedIdleMinutes } from './power';
import Choice from './Choice';
import SheetButtons from './SheetButtons';

const SIZE_LABELS: Record<string, TranslationKey> = { small: 'fleet.size.small', medium: 'fleet.size.medium', large: 'fleet.size.large', gpu: 'fleet.size.withGpu' };

export function SizeOptions({ sizes, value, onChange, name }: { sizes: SizeChoice[]; value: FleetMachineSize | null; onChange: (size: FleetMachineSize) => void; name: string }) {
  const words = useI18n();
  const { t, formatNumber } = words;
  const money = (amount: number) => formatNumber(amount, { style: 'currency', currency: 'USD', maximumFractionDigits: amount < 1 ? 3 : 2 });
  return (
    <RadioGroup aria-label={name} value={sizes.findIndex((preset) => value && sameSize(preset.size, value))} onChange={(event) => onChange(sizes[Number(event.target.value)].size)}>
      {sizes.map(({ id, size, providerType, cost }, index) => {
        const label = SIZE_LABELS[id] ? t(SIZE_LABELS[id]) : id;
        const about = formatSize(size, words);
        return (
          <Choice
            key={id}
            value={index}
            label={id === 'medium' ? `${label} · ${t('fleet.size.recommended')}` : label}
            lines={[about, ...(providerType && !about.includes(providerType) ? [providerType] : []), ...formatCost(cost, t, money)]}
          />
        );
      })}
    </RadioGroup>
  );
}

export function PowerOptions({ provider, power, idleMinutes, onChange }: {
  provider: FleetProvider;
  power: FleetPowerMode;
  idleMinutes: number;
  onChange: (power: FleetPowerMode, idleMinutes: number) => void;
}) {
  const { t } = useI18n();
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <Stack spacing={1}>
      <RadioGroup aria-label={t('fleet.power.title')} value={power} onChange={(event) => onChange(event.target.value === 'always-on' ? 'always-on' : 'sleep-when-idle', idleMinutes)}>
        <Choice value="sleep-when-idle" label={t('fleet.power.sleepWhenIdle')} lines={[t(POWER_HELP[provider]['sleep-when-idle'])]} />
        <Choice value="always-on" label={t('fleet.power.alwaysOn')} lines={[t(POWER_HELP[provider]['always-on'])]} />
      </RadioGroup>
      {power === 'sleep-when-idle' && (
        <Field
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
        />
      )}
    </Stack>
  );
}

interface MachineSheetProps {
  isOpen: boolean;
  machine: FleetMachineView;
  managed: NonNullable<FleetMachineView['managed']>;
  actions: MachineActions;
  onClose: () => void;
}

function SizeForm({ managed, actions, onClose }: MachineSheetProps) {
  const { t } = useI18n();
  const { info, loading, problem, reload } = useMachinesInfo();
  const [size, setSize] = useState(managed.size);
  const sizes = info?.sizes[managed.provider] ?? [];
  return (
    <Stack spacing={2}>
      <Typography color="textSecondary">{t('fleet.resize.intro')}</Typography>
      {loading && <Spinner />}
      {problem && <FleetProblemAlert dense problem={problem} onRetry={reload} />}
      {!loading && sizes.length === 0 && <Typography color="textSecondary">{t('fleet.resize.noOffers')}</Typography>}
      {sizes.length > 0 && <SizeOptions sizes={sizes} value={size} onChange={setSize} name={t('fleet.resize.sizes')} />}
      <SheetButtons>
        <MainButton disabled={sameSize(size, managed.size)} onClick={() => { onClose(); void actions.act({ action: 'resize', size }); }}>{t('fleet.resize.confirm')}</MainButton>
      </SheetButtons>
    </Stack>
  );
}

/** Another size for a rented machine. It restarts with it, and its details say so. */
export function SizeSheet(props: MachineSheetProps) {
  const { t } = useI18n();
  return (
    <Sheet open={props.isOpen} title={t('fleet.resize.title', { name: props.machine.name })} onClose={props.onClose}>
      {props.isOpen && <SizeForm {...props} />}
    </Sheet>
  );
}

function PowerForm({ managed, actions, onClose }: MachineSheetProps) {
  const { t } = useI18n();
  const [{ power, idleMinutes }, setChosen] = useState({ power: managed.power, idleMinutes: managed.idleMinutes });
  return (
    <Stack spacing={2}>
      <PowerOptions provider={managed.provider} power={power} idleMinutes={idleMinutes} onChange={(next, minutes) => setChosen({ power: next, idleMinutes: minutes })} />
      <SheetButtons>
        <MainButton onClick={() => { onClose(); void actions.act({ action: 'set-power', power, idleMinutes }); }}>{t('fleet.common.save')}</MainButton>
      </SheetButtons>
    </Stack>
  );
}

/** Whether a rented machine sleeps when nothing is to do. */
export function PowerSheet(props: MachineSheetProps) {
  const { t } = useI18n();
  return (
    <Sheet open={props.isOpen} title={t('fleet.power.dialogTitle', { name: props.machine.name })} onClose={props.onClose}>
      {props.isOpen && <PowerForm {...props} />}
    </Sheet>
  );
}
