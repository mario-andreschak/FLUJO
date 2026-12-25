'use client';

import { MenuItem, Stack } from '@mui/material';
import { Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { UltrateamModelChoice } from '@/shared/types/ultrateam';
import { TEAM_MACHINE } from './useModelChoices';
import type { TeamMachines } from './useTeam';

export interface SeatValue { model: string; effort: string; machineId: string }

/** Which AI a member works with, how hard it thinks, and on which machine. Another machine has other AIs. */
export default function Seat({ value, choices, machines, disabled, onChange }: {
  value: SeatValue;
  choices: UltrateamModelChoice[];
  machines: TeamMachines;
  disabled?: boolean;
  onChange: (change: Partial<SeatValue>) => void;
}) {
  const { t } = useI18n();
  const { model, effort, machineId } = value;
  const chosen = choices.find((choice) => choice.id === model || choice.name === model);
  const efforts = chosen?.efforts ?? [];
  const choose = (next: string) => {
    const isEffortOffered = !effort || choices.find((choice) => choice.id === next)?.efforts.includes(effort);
    onChange({ model: next, ...(isEffortOffered ? {} : { effort: '' }) });
  };
  const shared = { select: true, size: 'small', disabled, slotProps: { select: { displayEmpty: true } } } as const;
  return (
    <Stack spacing={1.5}>
      <Field {...shared} label={t('ultrateam.member.model')} value={chosen?.id ?? model} onChange={(event) => choose(event.target.value)}>
        <MenuItem value="">{t('ultrateam.member.modelDefault')}</MenuItem>
        {model && !chosen && <MenuItem value={model}>{model}</MenuItem>}
        {choices.map((choice) => <MenuItem key={choice.id} value={choice.id}>{choice.name}</MenuItem>)}
      </Field>
      {efforts.length > 0 && (
        <Field {...shared} label={t('ultrateam.member.effort')} value={efforts.includes(effort) ? effort : ''} onChange={(event) => onChange({ effort: event.target.value })}>
          <MenuItem value="">{t('ultrateam.member.effortDefault')}</MenuItem>
          {efforts.map((level) => <MenuItem key={level} value={level}>{level}</MenuItem>)}
        </Field>
      )}
      <Field {...shared} label={t('ultrateam.member.machine')} value={machineId} onChange={(event) => onChange({ machineId: event.target.value, model: '', effort: '' })}>
        <MenuItem value={TEAM_MACHINE}>{machines.teamMachineName}</MenuItem>
        {machineId && !machines.list.some((machine) => machine.machineId === machineId) && <MenuItem value={machineId}>{machineId}</MenuItem>}
        {machines.list.map((machine) => <MenuItem key={machine.machineId} value={machine.machineId}>{machine.name}</MenuItem>)}
      </Field>
    </Stack>
  );
}
