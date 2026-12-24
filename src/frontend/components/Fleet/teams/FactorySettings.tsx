'use client';

import { useState } from 'react';
import { Box, Link as MuiLink, MenuItem, Stack, Typography } from '@mui/material';
import Link from 'next/link';
import { Field, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FactoryFleet, FactoryFleetRequestKind } from '@/shared/types/factoryFleets';
import { clock } from '../page/machineWords';

/** Asks FACTORY for a change; false when it could not be sent. */
export type Ask = (kind: FactoryFleetRequestKind, fields: Record<string, unknown>, label: string) => Promise<boolean>;

const MAX_MACHINES = 256;

/** A value that is asked for with a button, or why it cannot be changed now. */
function Changeable({ label, value, help, why, isValid, isLong, onChange }: {
  label: string;
  value: string;
  help?: string;
  why?: string;
  isValid: (typed: string) => boolean;
  isLong?: boolean;
  onChange: (typed: string) => void;
}) {
  const { t } = useI18n();
  const [typed, setTyped] = useState<string | null>(null);
  const shown = typed ?? value;
  const isChanged = shown.trim() !== value;
  return (
    <Stack component="form" spacing={0.5} onSubmit={(event) => { event.preventDefault(); onChange(shown.trim()); setTyped(null); }}>
      <Field size="small" multiline={isLong} minRows={isLong ? 2 : undefined} label={label} help={why ?? help} disabled={why !== undefined} value={shown} onChange={(event) => setTyped(event.target.value)} />
      {isChanged && <Box sx={{ textAlign: 'right' }}><QuietButton type="submit" size="small" disabled={!isValid(shown.trim())}>{t('ultrateam.fleet.save')}</QuietButton></Box>}
    </Stack>
  );
}

/** How many machines the team has, what it is for, and its AI models (#1817). */
export default function FactorySettings({ team, ask }: { team: FactoryFleet; ask: Ask }) {
  const { t, formatDate, formatList } = useI18n();
  const { controls = {}, fleet, modelPolicy } = team;
  const { resize, rollout } = controls;
  const kind = (name: FactoryFleetRequestKind) => t(`ultrateam.fleet.kind.${name}`);
  const whyNot = (name: 'resize' | 'set-goal' | 'rollout') => (controls[name]?.available ? undefined : controls[name]?.why ?? '');
  const planned = String(resize?.machines ?? fleet.machines);
  const parked = team.machines.filter((machine) => machine.parked).length;
  const efforts = rollout?.efforts ?? [];
  const effort = rollout?.reasoningEffort ?? fleet.reasoningEffort ?? '';
  return (
    <Stack spacing={2}>
      <Changeable
        label={t('ultrateam.fleet.size')}
        value={planned}
        help={parked > 0 ? t('ultrateam.fleet.parked', { count: parked }) : undefined}
        why={whyNot('resize')}
        isValid={(typed) => /^\d+$/.test(typed) && Number(typed) >= 1 && Number(typed) <= MAX_MACHINES}
        onChange={(typed) => { void ask('resize', { machines: Number(typed) }, `${kind('resize')}: ${typed}`); }}
      />
      <Changeable
        isLong
        label={t('ultrateam.fleet.goal')}
        value={fleet.goal ?? ''}
        help={fleet.goalBy ? t('ultrateam.fleet.goalBy', { by: fleet.goalBy, time: fleet.goalSetAt ? clock(fleet.goalSetAt, { formatDate }) : '' }) : undefined}
        why={whyNot('set-goal')}
        isValid={Boolean}
        onChange={(text) => { void ask('set-goal', { text }, kind('set-goal')); }}
      />
      <div>
        <Typography sx={{ fontWeight: 570 }}>{t('machines.has.models')}</Typography>
        {fleet.model && <Typography variant="body2" color="textSecondary">{fleet.model}</Typography>}
        {modelPolicy && (
          <Typography variant="body2" color="textSecondary" data-testid="fleet-model-policy">
            {modelPolicy.modelId
              ? <>{t('ultrateam.fleet.policy', { name: modelPolicy.name, members: formatList(modelPolicy.members) })}{' '}<MuiLink component={Link} href={`/models?edit=${encodeURIComponent(modelPolicy.modelId)}`}>{t('ultrateam.fleet.policyEdit')}</MuiLink></>
              : t('ultrateam.fleet.policyMissing', { name: modelPolicy.name })}
          </Typography>
        )}
      </div>
      {efforts.length > 0 && (
        <Field
          select
          size="small"
          label={t('ultrateam.fleet.effort')}
          help={whyNot('rollout')}
          disabled={!rollout?.available}
          value={efforts.includes(effort) ? effort : ''}
          onChange={({ target: { value } }) => { if (value !== effort) void ask('rollout', { reasoningEffort: value }, `${kind('rollout')}: ${value}`); }}
        >
          {efforts.map((value) => <MenuItem key={value} value={value}>{value}</MenuItem>)}
        </Field>
      )}
    </Stack>
  );
}
